import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    get_component_style,
    connect_system_style_changes,
} from '../../conveniences/style.js';
import { has_style_class, is_internal_actor } from './actors.js';
import { POPUP_CORNER_RADIUS_KEYS } from '../../settings/keys.js';
import {
    POPUP_BACKGROUND_STYLES,
    POPUP_SURFACE_STYLES,
    PopupBlurTargets,
} from './targets.js';
import { PopupBlurSurface } from './surface/blur_surface.js';
import { PopupBlurMessageStacks } from './message_stacks.js';
import { PopupUnblurredSurfaces } from './unblurred_surfaces.js';
import { DialogBackdrops } from './dialog_backdrops.js';

const KEYBOARD_STYLE_CLASS = 'bms-keyboard-surface';
const BLUR_PARENT_STYLE_CLASS = 'bms-popup-blur-parent';
const BACKGROUND_STYLE_CLASSES = [...POPUP_BACKGROUND_STYLES, ...POPUP_SURFACE_STYLES];

export const PopupBlur = class PopupBlur {
    constructor(connections, settings, effects_manager) {
        this.connections = connections;
        this.settings = settings;
        this.effects_manager = effects_manager;
        this.surfaces = new Map();
        this.containers = new Set();
        this.queued_actors = new Set();
        this.follow_up_actors = new Set();
        this.keyboard_actors = new Set();
        this.unblurred_surfaces = new PopupUnblurredSurfaces(settings);
        this.watched_actors = new WeakSet();
        this.queued_rescans = new Set();
        this.rescans = new Map();
        this.blur_parents = new Map();
        this.message_stacks = new PopupBlurMessageStacks(connections);
        this.targets = new PopupBlurTargets();
        this.dialog_backdrops = new DialogBackdrops(settings, effects_manager);
        this.queue_id = 0;
        this.follow_up_queue_id = 0;
        this.initial_actors = new Set();
        this.initial_queue_id = 0;
        this.reset_id = 0;
        this.enabled = false;
    }

    enable() {
        if (this.enabled) {
            this._log("blur already enabled");
            return;
        }

        this._log("blurring popup surfaces");
        this.enabled = true;

        this.update_background();
        connect_system_style_changes(this.connections, () => {
            this.update_background();
            if (this.settings.popup.PIPELINE_AUTO_MODE)
                this.update_pipeline();
        });
        this.connections.connect(
            Main.layoutManager,
            'monitors-changed',
            () => this.surfaces.forEach(surface => surface.queue_update())
        );
        this.connections.connect(
            this.settings.popup.settings,
            'changed::show-border',
            () => this.surfaces.forEach(surface => surface.style.update_border())
        );
        this.connections.connect(
            this.settings.popup.settings,
            'changed::show-shadow',
            () => this.surfaces.forEach(surface => surface.update_shadow_visibility())
        );
        const radius_keys = [
            'override-corner-radii',
            'rounded-corners',
            ...POPUP_CORNER_RADIUS_KEYS,
        ];
        this.connections.connect(
            this.settings.popup.settings,
            radius_keys.map(key => `changed::${key}`),
            () => this.surfaces.forEach(surface => surface.update_settings())
        );

        this.track_container(Main.uiGroup);
        Main.osdWindowManager._osdWindows.forEach(window => this.track_container(window));
        this.track_container(Main.layoutManager.modalDialogGroup);
        this.track_container(Main.layoutManager.screenShieldGroup);
        this.track_container(Main.messageTray._bannerBin);
        this.track_container(Main.panel.statusArea.quickSettings.menu._overlay);
        this.track_container(global.window_group);
        this.track_keyboard();

        if (this.settings.popup.BLUR_BEHIND_DIALOGS)
            this.dialog_backdrops.enable();
    }

    track_container(container, root_actor = null) {
        if (!container || this.containers.has(container))
            return;

        this.watch_actor(container);
        this.containers.add(container);
        this.message_stacks.track_container(container);

        if (!root_actor) {
            container.get_children().forEach(child => {
                if (child.mapped)
                    this.try_blur(child);
                else
                    this.queue_initial_blur(child);
            });
        }

        this.connections.connect(
            container,
            'child-added',
            (_, child) => {
                if (root_actor) {
                    this.queued_actors.delete(child);
                    this.follow_up_actors.delete(child);
                    this.watch_actor(child);
                    this.queue_try_blur(root_actor);
                } else {
                    this.queue_try_blur(child);
                }
            }
        );
        this.connections.connect(container, 'child-removed', (_, child) => {
            this.initial_actors.delete(child);
            // Destroy handlers have already forgotten actors removed during disposal.
            if (this.watched_actors.has(child) || this.surfaces.has(child))
                this.queue_try_blur(child);
        });
    }

    /// Blurs the popups that are still hidden one at a time while the shell is idle, as doing all of
    /// them at once holds up several frames.
    queue_initial_blur(actor) {
        this.initial_actors.add(actor);
        if (this.initial_queue_id)
            return;

        this.initial_queue_id = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            const [next] = this.initial_actors;
            if (next) {
                this.initial_actors.delete(next);
                this.try_blur(next);
            }

            if (this.initial_actors.size)
                return GLib.SOURCE_CONTINUE;

            this.initial_queue_id = 0;
            return GLib.SOURCE_REMOVE;
        });
    }

    track_keyboard() {
        const keyboard_box = Main.layoutManager.keyboardBox;
        this.track_container(keyboard_box);

        this.connections.connect(
            keyboard_box,
            'child-added',
            (_, child) => this.update_keyboard_style(child)
        );
        this.connections.connect(
            keyboard_box,
            'child-removed',
            (_, child) => {
                if (this.keyboard_actors.delete(child))
                    this.clear_keyboard_style(child);
            }
        );
    }

    try_blur(actor) {
        if (is_internal_actor(actor))
            return;

        if (!actor.get_stage()) {
            this.forget_detached_actor(actor);
            return;
        }

        this.message_stacks.scan(actor);
        this.track_container(actor._delegate?._overlay);

        const targets = this.targets.find(actor);

        if (
            this.targets.is_blur_target_actor(actor)
            || has_style_class(actor, 'switcher-popup')
            || actor.get_parent() === global.window_group
        )
            this.track_container(actor);

        if (targets.length > 0)
            this.update_rescans(actor, targets.some(target => this.targets.is_opt_in(target)));

        targets.forEach(target => this.blur_actor(target, actor));

        const menu_box = actor._delegate?.box;
        if (menu_box instanceof St.Widget && menu_box !== actor
            && !this.targets.is_blur_target_actor(menu_box))
            this.track_container(menu_box, actor);
    }

    /// Extensions may fill a popup with opted in surfaces when it is first shown, so every popup
    /// is searched again then, once. One that has such surfaces may add or replace them while it
    /// lives, so it is searched again whenever it is shown or its size changes.
    update_rescans(actor, has_opt_in_targets) {
        const rescan = this.rescans.get(actor);
        if (rescan && rescan.opt_in === has_opt_in_targets)
            return;

        this.watch_actor(actor);
        if (rescan)
            rescan.ids.forEach(id => this.connections.disconnect(actor, id));

        if (has_opt_in_targets) {
            const ids = this.connections.connect(
                actor,
                ['notify::mapped', 'notify::allocation'],
                () => this.queue_rescan(actor)
            );
            this.rescans.set(actor, { opt_in: true, ids });
        } else if (!rescan) {
            const id = this.connections.connect(actor, 'notify::mapped', () => {
                if (!actor.mapped)
                    return;
                this.connections.disconnect(actor, id);
                this.rescans.set(actor, { opt_in: false, ids: [] });
                this.queue_rescan(actor);
            });
            this.rescans.set(actor, { opt_in: false, ids: [id] });
        } else {
            // its opted in surfaces are gone, so it is a plain popup again
            this.rescans.set(actor, { opt_in: false, ids: [] });
        }
    }

    /// A rescan only looks for surfaces that are already there, so it needs no follow-up.
    queue_rescan(actor) {
        if (!actor.mapped)
            return;
        if (!this.queued_actors.has(actor))
            this.queued_rescans.add(actor);
        this.queue_try_blur(actor, false);
    }

    queue_try_blur(actor, follow_up = true) {
        if (is_internal_actor(actor))
            return;

        this.watch_actor(actor);
        if (follow_up)
            this.queued_rescans.delete(actor);
        this.queued_actors.add(actor);
        if (this.queue_id)
            return;

        this.queue_id = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this.queue_id = 0;
            const actors = [...this.queued_actors];
            const rescans = new Set(this.queued_rescans);
            this.queued_actors.clear();
            this.queued_rescans.clear();

            actors.forEach(queued_actor => this.try_blur(queued_actor));
            this.queue_follow_up_blurs(actors.filter(queued_actor => !rescans.has(queued_actor)));

            return GLib.SOURCE_REMOVE;
        });
    }

    queue_follow_up_blurs(actors) {
        actors.filter(actor => actor.get_stage())
            .forEach(actor => this.follow_up_actors.add(actor));

        if (this.follow_up_queue_id || this.follow_up_actors.size === 0)
            return;

        this.follow_up_queue_id = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this.follow_up_queue_id = 0;
            const follow_up_actors = [...this.follow_up_actors];
            this.follow_up_actors.clear();

            follow_up_actors.forEach(actor => this.try_blur(actor));

            return GLib.SOURCE_REMOVE;
        });
    }

    cancel_queued_blurs() {
        if (this.initial_queue_id) {
            GLib.source_remove(this.initial_queue_id);
            this.initial_queue_id = 0;
        }
        this.initial_actors.clear();
        if (this.queue_id) {
            global.compositor.get_laters().remove(this.queue_id);
            this.queue_id = 0;
        }
        if (this.follow_up_queue_id) {
            GLib.source_remove(this.follow_up_queue_id);
            this.follow_up_queue_id = 0;
        }
        this.queued_actors.clear();
        this.queued_rescans.clear();
        this.follow_up_actors.clear();
    }

    blur_actor(target, root_actor) {
        if (this.surfaces.has(target))
            return;

        root_actor = this.get_dialog_root(target) ?? root_actor;

        // an opted in surface is of the kind of the popup it sits in, which isn't blurred either
        // when its kind is switched off
        const popup = this.targets.is_opt_in(target) ? this.get_popup(target, root_actor) : null;
        const surface_type = this.targets.get_surface_type(popup ?? target, root_actor);
        if (surface_type.blur_property && !this.settings.popup[surface_type.blur_property]) {
            this.watch_actor(popup ?? target);
            this.unblurred_surfaces.add(popup ?? target);
            return;
        }

        this.destroy_blurred_ancestors(target, root_actor);

        const { parent, sibling } = this.get_overlay_parent(target, root_actor);
        const surface = new PopupBlurSurface(
            this.settings,
            this.effects_manager,
            target,
            root_actor,
            parent,
            sibling,
            surface_type,
            () => this.destroy_blur(target)
        );

        if (surface.enable())
            this.surfaces.set(target, surface);
    }

    get_dialog_root(target) {
        for (let actor = target; actor; actor = actor.get_parent()) {
            if (actor._lightbox && actor.backgroundStack)
                return actor;
        }
        return null;
    }

    destroy_blurred_ancestors(target, root_actor) {
        const is_opt_in = this.targets.is_opt_in(target);
        for (let actor = target.get_parent(); actor; actor = actor.get_parent()) {
            if (this.surfaces.has(actor) && (is_opt_in || this.targets.prefers_descendant_targets(actor)))
                this.destroy_blur(actor);
            if (is_opt_in && this.targets.is_blur_target_actor(actor))
                this.mark_blur_parent(actor, root_actor);
        }
    }

    /// A popup surface whose opted in descendants are blurred instead has no background.
    mark_blur_parent(actor, root_actor) {
        if (this.blur_parents.has(actor))
            return;

        this.blur_parents.set(actor, root_actor);
        actor.add_style_class_name(BLUR_PARENT_STYLE_CLASS);
        this.connections.connect(actor, 'destroy', () => this.blur_parents.delete(actor));
    }

    get_popup(target, root_actor) {
        for (let actor = target.get_parent(); actor; actor = actor.get_parent()) {
            if (this.targets.is_blur_target_actor(actor))
                return actor;
            if (actor === root_actor)
                break;
        }
        return null;
    }

    /// Once none of its opted in descendants is blurred anymore, for example because their
    /// extension was disabled, a popup surface is blurred and has its background again.
    restore_blur_parents() {
        const opt_in_targets = [...this.surfaces.values()]
            .filter(surface => surface.opted_in)
            .map(surface => surface.target);

        this.blur_parents.forEach((root_actor, actor) => {
            if (opt_in_targets.some(target => actor.contains(target)))
                return;

            this.blur_parents.delete(actor);
            actor.remove_style_class_name(BLUR_PARENT_STYLE_CLASS);
            // a destroyed popup is forgotten, and takes its surfaces with it
            if (this.watched_actors.has(root_actor))
                this.queue_try_blur(root_actor);
        });
    }

    get_overlay_parent(target, root_actor) {
        if (has_style_class(target, 'screenshot-ui-panel')) {
            const parent = Main.screenshotUI;
            let sibling = target;
            while (sibling.get_parent() && sibling.get_parent() !== parent)
                sibling = sibling.get_parent();
            return { parent, sibling };
        }

        const background_stack = root_actor.backgroundStack;
        if (root_actor._lightbox && background_stack.contains(target)) {
            let sibling = target;
            while (sibling.get_parent() !== background_stack)
                sibling = sibling.get_parent();
            return { parent: background_stack, sibling };
        }

        const overlay_groups = [
            Main.uiGroup,
            Main.layoutManager.modalDialogGroup,
            Main.layoutManager.screenShieldGroup,
        ];

        // A scan can discover several dialogs with a shared container as root.
        // Place each blur above earlier dialogs and below its own dialog.
        let actor = target;
        let child = null;
        for (let parent = actor.get_parent(); parent; parent = actor.get_parent()) {
            if (overlay_groups.includes(parent))
                return { parent, sibling: actor };

            if (parent === global.window_group)
                return { parent: actor, sibling: child ?? actor.get_last_child() };

            child = actor;
            actor = parent;
        }

        return { parent: Main.uiGroup, sibling: null };
    }

    watch_actor(actor) {
        if (this.watched_actors.has(actor))
            return;

        this.watched_actors.add(actor);
        this.connections.connect(actor, 'destroy', () => {
            this.containers.delete(actor);
            this.queued_actors.delete(actor);
            this.follow_up_actors.delete(actor);
            this.keyboard_actors.delete(actor);
            this.unblurred_surfaces.forget(actor);
            this.rescans.delete(actor);
            this.queued_rescans.delete(actor);
            this.watched_actors.delete(actor);
        });
    }

    destroy_blur(target) {
        const surface = this.surfaces.get(target);
        if (!surface)
            return;

        this.surfaces.delete(target);
        surface.destroy();
        if (surface.opted_in)
            this.restore_blur_parents();
    }

    forget_detached_actor(actor) {
        // The queued scan lets ordinary reparenting finish before releasing an offstage subtree.
        this.destroy_blur(actor);
        actor.get_children().forEach(child => this.forget_detached_actor(child));
        this.containers.delete(actor);
        this.queued_actors.delete(actor);
        this.follow_up_actors.delete(actor);
        if (this.keyboard_actors.delete(actor))
            this.clear_keyboard_style(actor);
        this.unblurred_surfaces.remove(actor);
        this.message_stacks.untrack_actor(actor);
        this.connections.disconnect_all_for(actor);
        this.watched_actors.delete(actor);
        this.rescans.delete(actor);
        this.queued_rescans.delete(actor);
    }

    reset() {
        if (!this.enabled)
            return;

        this.disable();
        this.reset_id = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this.reset_id = 0;

            if (this.settings.popup.BLUR)
                this.enable();

            return GLib.SOURCE_REMOVE;
        });
    }

    update_pipeline() {
        this.surfaces.forEach(surface => surface.update_pipeline());
    }

    update_dialog_backdrops() {
        this.dialog_backdrops.disable();
        if (this.settings.popup.BLUR_BEHIND_DIALOGS)
            this.dialog_backdrops.enable();
    }

    update_background() {
        BACKGROUND_STYLE_CLASSES.forEach(style => Main.uiGroup.remove_style_class_name(style));

        const background_style = this.get_background_style_class();
        if (background_style)
            Main.uiGroup.add_style_class_name(background_style);

        Main.layoutManager.keyboardBox.get_children()
            .forEach(actor => this.update_keyboard_style(actor, background_style));
        this.surfaces.forEach(surface => surface.update_settings());
        this.unblurred_surfaces.update();
    }

    get_background_style_class() {
        if (!this.settings.popup.OVERRIDE_BACKGROUND)
            return null;

        const styles = this.settings.popup.PRESERVE_SHELL_THEME
            ? POPUP_SURFACE_STYLES
            : POPUP_BACKGROUND_STYLES;
        return styles[get_component_style(this.settings.popup.STYLE_POPUP, POPUP_BACKGROUND_STYLES)];
    }

    update_keyboard_style(actor, background_style = this.get_background_style_class()) {
        this.watch_actor(actor);
        this.keyboard_actors.add(actor);
        BACKGROUND_STYLE_CLASSES.forEach(style => actor.remove_style_class_name(style));
        actor.add_style_class_name(KEYBOARD_STYLE_CLASS);
        if (background_style)
            actor.add_style_class_name(background_style);
    }

    clear_keyboard_style(actor) {
        actor.remove_style_class_name(KEYBOARD_STYLE_CLASS);
        BACKGROUND_STYLE_CLASSES.forEach(style => actor.remove_style_class_name(style));
    }

    disable() {
        if (this.reset_id) {
            GLib.source_remove(this.reset_id);
            this.reset_id = 0;
        }

        this.cancel_queued_blurs();

        this._log("removing blur from popup surfaces");
        this.enabled = false;
        this.connections.disconnect_all();
        this.dialog_backdrops.disable();

        this.keyboard_actors.forEach(actor => this.clear_keyboard_style(actor));
        this.keyboard_actors.clear();
        this.unblurred_surfaces.clear();
        BACKGROUND_STYLE_CLASSES.forEach(style => Main.uiGroup.remove_style_class_name(style));

        this.surfaces.forEach(surface => surface.destroy());
        this.surfaces.clear();
        this.containers.clear();
        this.watched_actors = new WeakSet();
        this.rescans.clear();
        this.blur_parents.forEach((_, actor) => actor.remove_style_class_name(BLUR_PARENT_STYLE_CLASS));
        this.blur_parents.clear();
        this.message_stacks.disable();
    }

    _log(str) {
        if (this.settings.DEBUG)
            console.log(`[Blur my Shell > popup blur]        ${str}`);
    }
};
