import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { ControlsState } from 'resource:///org/gnome/shell/ui/overviewControls.js';

import { Connections } from '../../conveniences/connections.js';
import { is_extension_active } from '../../conveniences/extensions.js';
import {
    connect_system_style_changes,
    get_pipeline_id,
} from '../../conveniences/style.js';
import { get_workspace_backgrounds, set_workspace_shadow_opacity } from '../workspace_background.js';
import { PanelDiscovery } from './panel_discovery.js';
import {
    create_panel_background,
    fade_panel_background,
    place_panel_background,
    reset_panel_background_fade,
} from './panel_background.js';
import { get_proximity_windows, has_window_near_panel } from './window_proximity.js';
import {
    TRANSPARENT_PANEL_STYLE,
    overview_aware_style,
    panel_style,
    set_panel_style_class,
    unblurred_style,
    update_light_text,
    update_panel_border_radius,
} from './panel_style.js';

const HIDETOPBAR_UUID = 'hidetopbar@mathieu.bidon.ca';

export const PanelBlur = class PanelBlur {
    constructor(connections, settings, effects_manager) {
        this.connections = connections;
        this.window_connections = new Connections();
        this.window_signal_ids = new Map();
        this.workspace_shadow_records = new Map();
        this.workspace_shadow_adjustment = null;
        this.settings = settings;
        this.effects_manager = effects_manager;
        this.actors_list = [];
        this.queued_updates = new Map();
        this.discovery = new PanelDiscovery(connections, settings, panel => this.maybe_blur_panel(panel));
        this.visibility_update_id = 0;
        this.panel_radius_update_id = 0;
        this.enabled = false;
        this._in_overview = false;
        this.hidetopbar_active = false;
    }

    enable() {
        if (this.enabled) {
            this._log("blur already enabled");
            return;
        }

        this._log("blurring top panel");
        this.enabled = true;
        this._dirty = false;
        this.watched_panels = new WeakSet();
        this._in_overview = Main.overview.visible;
        this.hidetopbar_active = is_extension_active(HIDETOPBAR_UUID);
        this.connections.connect(Main.extensionManager, 'extension-state-changed', (_, extension) => {
            if (extension.uuid !== HIDETOPBAR_UUID
                || is_extension_active(HIDETOPBAR_UUID) === this.hidetopbar_active)
                return;

            this.hidetopbar_active = !this.hidetopbar_active;
            this.connect_to_windows_and_overview();
        });
        this.discovery.enable();

        // Hide the panel blur first to avoid the panel background from display on login
        this.panel_hide_blur_startup();

        this.connect_to_windows_and_overview();

        this.connections.connect(Main.layoutManager, 'monitors-changed', () => {
            this._dirty = true;
            // static backgrounds must not query a monitor that has just disappeared
            [...this.actors_list]
                .filter(actors => actors.static_blur)
                .forEach(actors => this.destroy_blur(actors));
        });

        // the panels only have their new geometry once the work areas are updated
        this.connections.connect(global.display, 'workareas-changed', _ => {
            if (this._dirty) {
                this.reset();
                this._dirty = false;
            } else {
                this.discovery.blur_extra_panel_boxes();
            }
        });

        connect_system_style_changes(this.connections, () => {
            if (this.settings.panel.PIPELINE_AUTO_MODE)
                this.update_pipeline();
            this.update_visibility();
        });
    }

    reset() {
        if (!this.enabled) {
            this._log("reset called but blur is not enabled");
            return;
        }

        this._log("resetting...");

        this.disable();
        this.enable();
    }

    /// Blur a panel only if it is not already blurred (contained in the list). Other extensions call
    /// this too, like Multi Monitor Bar, even while panel blur is off.
    maybe_blur_panel(panel) {
        if (!this.enabled || this._dirty)
            return;

        if (!this.watched_panels.has(panel)) {
            this.watched_panels.add(panel);
            this.connections.connect(panel, 'parent-set', () => {
                const actors = this.actors_list.find(actors => actors.widgets.panel === panel);
                if (actors)
                    this.destroy_blur(actors);
                if (panel.get_stage()) {
                    this.maybe_blur_panel(panel);
                }
            });
        }
        if (panel.get_stage() && !this.actors_list.some(actors => actors.widgets.panel === panel))
            this.blur_panel(panel);
    }

    /// Blur a panel
    blur_panel(panel) {
        let wrapper = null;
        let panel_box = panel.get_parent();
        let is_dtp_panel = false;
        if (!panel_box.name) {
            is_dtp_panel = true;
            wrapper = panel_box;
            panel_box = panel_box.get_parent();
        }

        let monitor = Main.layoutManager.findMonitorForActor(panel);
        if (!monitor)
            return;

        const { background, background_group, bg_manager, pipeline, static_blur } =
            create_panel_background(panel_box, monitor, this.settings, this.effects_manager);

        const actors = {
            widgets: {
                panel,
                wrapper,
                panel_box,
                background,
                background_group,
            },
            radius_style: null,
            last_target_class: null,
            static_blur,
            monitor,
            bg_manager,
            pipeline,
            signal_records: [],
            is_dtp_panel,
            should_override: true,
        };
        this.actors_list.push(actors);

        this.connect_actor_signals(actors,
            panel,
            ['notify::allocation', 'notify::size', 'notify::position'],
            _ => this.queue_update_size(actors)
        );

        if (wrapper) {
            this.connect_actor_signals(actors,
                wrapper,
                ['notify::allocation', 'notify::size', 'notify::position'],
                _ => this.queue_update_size(actors)
            );
        }
        this.connect_actor_signals(actors,
            panel_box,
            ['notify::size', 'notify::position'],
            _ => this.queue_update_size(actors)
        );
        this.connect_actor_signals(actors,
            panel_box.get_parent(),
            'notify::position',
            _ => this.queue_update_size(actors)
        );

        // the background group is destroyed before the panel when their
        // shared parent goes away (e.g. Dash to Panel being disabled)
        this.connect_actor_signals(actors,
            panel,
            'destroy',
            _ => this.destroy_blur(actors)
        );
        this.connect_actor_signals(actors,
            background_group,
            'destroy',
            _ => this.destroy_blur(actors)
        );
        // discovery can run in BEFORE_REDRAW, deferring geometry again would miss this frame
        this.update_size(actors);
        this.update_visibility();
        this.update_workspace_shadows();
    }

    connect_actor_signals(actors, actor, signals, handler) {
        const ids = this.connections.connect(actor, signals, handler);
        actors.signal_records.push({
            actor,
            ids: Array.isArray(ids) ? ids : [ids],
        });
    }

    queue_update_size(actors) {
        if (this.queued_updates.has(actors))
            return;

        const source_id = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this.queued_updates.delete(actors);
            this.update_size(actors);
            return GLib.SOURCE_REMOVE;
        });
        this.queued_updates.set(actors, source_id);
    }

    update_size(actors) {
        if (!place_panel_background(actors))
            return;

        const current_monitor = Main.layoutManager.findMonitorForActor(actors.widgets.panel);
        if (current_monitor)
            actors.monitor = current_monitor;

        this.set_should_override_panel(actors, actors.should_override);
    }

    /// Hides the blur while in the overview, if the preferences say so.
    connect_to_overview() {
        this._in_overview = Main.overview.visible;
        this.actors_list.forEach(reset_panel_background_fade);
        if (!this.settings.panel.UNBLUR_IN_OVERVIEW) {
            if (this.settings.panel.MATCH_THEME_IN_OVERVIEW) {
                this.window_connections.connect(Main.overview, ['showing', 'shown'], () => {
                    this._in_overview = true;
                    this.update_light_text();
                });
                this.window_connections.connect(Main.overview, 'hidden', () => {
                    this._in_overview = false;
                    this.update_light_text();
                });
            }
            return;
        }

        const controls = Main.overview._overview.controls;
        this.workspace_shadow_adjustment = controls._stateAdjustment;
        this.window_connections.connect(this.workspace_shadow_adjustment, 'notify::value',
            () => this.update_workspace_shadows());
        this.window_connections.connect(Main.overview, ['showing', 'hidden'],
            () => this.update_workspace_shadows());
        this.update_workspace_shadows();

        const entered = () => {
            this._in_overview = true;
            this.hide();
        };
        const left = () => {
            this._in_overview = false;
            this.panel_hide_blur_dynamically();
            this.update_visibility();
            this.queue_panel_border_radius_update();
        };

        if (this.hidetopbar_active) {
            this._in_overview = this.in_app_grid();
            const update = () => {
                if (this.in_app_grid() === this._in_overview)
                    return;
                if (this._in_overview)
                    left();
                else
                    entered();
            };
            this.window_connections.connect(controls._stateAdjustment, 'notify::value', update);
            this.window_connections.connect(controls._appDisplay, ['show', 'hide'], update);
            this.window_connections.connect(Main.overview, 'hidden', update);
        } else {
            this.window_connections.connect(Main.overview, 'showing', () => {
                this._in_overview = true;
                this.hide(true);
            });
            this.window_connections.connect(Main.overview, 'shown', entered);
            this.window_connections.connect(Main.overview, 'hiding', () => {
                this.actors_list.filter(actors => actors.static_blur).forEach(actors => {
                    if (!this.settings.panel.OVERRIDE_BACKGROUND_DYNAMICALLY)
                        actors.widgets.background.show();
                    fade_panel_background(actors, 255);
                });
            });
            this.window_connections.connect(Main.overview, 'hidden', () => {
                left();
                this.actors_list
                    .filter(actors => !actors.widgets.background.visible)
                    .forEach(actors => this.fade_out_overview_blur(actors));
            });
        }
    }

    workspace_shadow_opacity() {
        const adjustment = this.workspace_shadow_adjustment;
        if (!adjustment || !Main.overview.visible)
            return 1;

        const { currentState, initialState, finalState } = adjustment.getStateTransitionParams();
        if (initialState !== ControlsState.HIDDEN && finalState !== ControlsState.HIDDEN)
            return 1;

        // app grid can transition directly to the desktop
        const extent = Math.max(initialState, finalState, ControlsState.WINDOW_PICKER);
        const progress = currentState / extent;
        // shadow is transparent at the last 10% of the transition
        return Math.clamp((progress - 0.10) / 0.75, 0, 1);
    }

    update_workspace_shadows() {
        const opacity = this.workspace_shadow_opacity();
        const backgrounds = new Set();
        if (opacity < 1 && this.actors_list.length > 0) {
            const { _workspacesViews } = Main.overview._overview.controls._workspacesDisplay;
            const monitors = new Set(this.actors_list.map(actors => actors.monitor.index));
            for (const monitor of monitors) {
                const view = _workspacesViews[monitor];
                if (!view)
                    continue;
                for (const background of get_workspace_backgrounds(view))
                    if (background.mapped)
                        backgrounds.add(background);
            }
        }

        for (const [background, id] of this.workspace_shadow_records) {
            if (!backgrounds.has(background)) {
                set_workspace_shadow_opacity(background, 1);
                this.window_connections.disconnect(background, id);
                this.workspace_shadow_records.delete(background);
            }
        }
        for (const background of backgrounds) {
            if (!this.workspace_shadow_records.has(background)) {
                const id = this.window_connections.connect(background, 'destroy',
                    () => this.workspace_shadow_records.delete(background));
                this.workspace_shadow_records.set(background, id);
            }
            set_workspace_shadow_opacity(background, opacity);
        }
    }

    /// A panel without blur shows the sharp wallpaper once the overview is gone, so its blur takes
    /// over from the one of the overview and fades out instead of leaving a sudden change.
    fade_out_overview_blur(actors) {
        reset_panel_background_fade(actors);
        actors.widgets.background.show();
        fade_panel_background(actors, 0, () => {
            reset_panel_background_fade(actors);
            this.update_visibility();
        });
    }

    /// Hide Top Bar shows the panel above the overview, so only the app grid unblurs it
    is_unblurred_by_overview() {
        if (!this.settings.panel.UNBLUR_IN_OVERVIEW)
            return false;
        return this.in_overview()
            || (!this.hidetopbar_active && this.discovery.main_panel?.has_style_pseudo_class('overview'));
    }

    /// The app grid can stay visible off screen once the overview is back to the windows.
    in_app_grid() {
        const controls = Main.overview._overview.controls;
        return Main.overview.visible
            && controls._stateAdjustment.value > ControlsState.WINDOW_PICKER
            && controls._appDisplay.visible;
    }

    /// Connect to windows disable transparency when a window is too close
    connect_to_windows() {
        if (
            this.settings.panel.OVERRIDE_BACKGROUND_DYNAMICALLY
        ) {
            this.window_connections.connect(Main.overview, ['showing', 'hiding'],
                _ => this.update_visibility()
            );

            this.window_connections.connect(Main.sessionMode, 'updated',
                _ => this.update_visibility()
            );

            for (const meta_window_actor of global.get_window_actors()) {
                this.on_window_actor_added(
                    meta_window_actor.get_parent(), meta_window_actor
                );
            }

            this.window_connections.connect(global.window_group, 'child-added',
                this.on_window_actor_added.bind(this)
            );
            this.window_connections.connect(global.window_group, 'child-removed',
                this.on_window_actor_removed.bind(this)
            );

            this.window_connections.connect(global.window_manager, 'switch-workspace',
                _ => this.update_visibility()
            );

            this.update_visibility();
        } else {
            this.actors_list.forEach(
                actors => this.set_should_override_panel(actors, true)
            );
        }
    }

    /// An helper to connect to both the windows and overview signals.
    /// This is the only function that should be directly called, to prevent
    /// inconsistencies with signals not being disconnected.
    connect_to_windows_and_overview() {
        this.disconnect_from_windows_and_overview();
        this.connect_to_overview();
        this.connect_to_windows();

        if (this.is_unblurred_by_overview())
            this.hide();
        else if (!this.settings.panel.OVERRIDE_BACKGROUND_DYNAMICALLY)
            this.show();
    }

    /// Disconnect all the connections created by connect_to_windows
    disconnect_from_windows_and_overview() {
        this.workspace_shadow_adjustment = null;
        this.update_workspace_shadows();
        this.window_connections.disconnect_all();
        this.window_signal_ids = new Map();
    }

    /// Callback when a new window is added
    on_window_actor_added(container, meta_window_actor) {
        if (this.window_signal_ids.has(meta_window_actor))
            return;

        this.window_signal_ids.set(meta_window_actor, true);
        this.window_connections.connect(
            meta_window_actor,
            ['notify::allocation', 'notify::visible'],
            () => this.queue_visibility_update()
        );
        this.window_connections.connect(meta_window_actor, 'destroy', () => {
            this.window_signal_ids.delete(meta_window_actor);
            this.queue_visibility_update();
        });
        this.queue_visibility_update();
    }

    /// Callback when a window is removed
    on_window_actor_removed(container, meta_window_actor) {
        if (!this.window_signal_ids.has(meta_window_actor))
            return;

        this.window_connections.disconnect_all_for(meta_window_actor);
        this.window_signal_ids.delete(meta_window_actor);
        this.queue_visibility_update();
    }

    queue_visibility_update() {
        if (this.visibility_update_id)
            return;

        this.visibility_update_id = global.compositor.get_laters().add(
            Meta.LaterType.BEFORE_REDRAW,
            () => {
                this.visibility_update_id = 0;
                this.update_visibility();
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    clear_visibility_update() {
        if (!this.visibility_update_id)
            return;

        global.compositor.get_laters().remove(this.visibility_update_id);
        this.visibility_update_id = 0;
    }

    queue_panel_border_radius_update() {
        if (this.panel_radius_update_id)
            return;

        this.panel_radius_update_id = global.compositor.get_laters().add(
            Meta.LaterType.BEFORE_REDRAW,
            () => {
                this.panel_radius_update_id = 0;
                this.actors_list.forEach(actors =>
                    update_panel_border_radius(actors, actors.last_target_class, this.settings)
                );
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    clear_panel_border_radius_update() {
        if (!this.panel_radius_update_id)
            return;

        global.compositor.get_laters().remove(this.panel_radius_update_id);
        this.panel_radius_update_id = 0;
    }

    /// Update the visibility of the blur effect
    update_visibility() {
        if (this.is_unblurred_by_overview()) {
            this.actors_list.forEach(actors => {
                if (!actors.widgets.background_group.get_transition('opacity'))
                    actors.widgets.background.hide();
                this.set_should_override_panel(actors, true);
            });
            return;
        }

        if (!Main.sessionMode.hasWindows) {
            this.actors_list.forEach(
                actors => this.set_should_override_panel(actors, true)
            );
            return;
        }

        if (!Main.layoutManager.primaryMonitor)
            return;

        const windows = get_proximity_windows();
        // Dash to Panel has its own setting for this
        this.actors_list
            .filter(actors => !actors.is_dtp_panel)
            .forEach(actors =>
                this.set_should_override_panel(actors, !has_window_near_panel(actors, windows))
            );

        this.actors_list
            .filter(actors => actors.is_dtp_panel)
            .forEach(actors => {
                this.set_should_override_panel(
                    actors, actors.should_override
                );
            });
    }

    /// Choose wether or not the panel background should be overriden, in
    /// respect to its argument and the `override-background` setting.
    set_should_override_panel(actors, should_override) {
        actors.should_override = should_override;

        const panel = this.settings.panel;
        if (!panel.OVERRIDE_BACKGROUND)
            set_panel_style_class(actors, null, this.settings);
        else if (!panel.OVERRIDE_BACKGROUND_DYNAMICALLY)
            set_panel_style_class(actors, overview_aware_style(this.settings, this.in_overview()), this.settings);
        else if (panel.OVERRIDE_BACKGROUND_DYNAMICALLY_MODE === 0 && should_override)
            this.proximity_hide(actors);
        else if (panel.OVERRIDE_BACKGROUND_DYNAMICALLY_MODE === 0)
            this.proximity_show(actors);
        else if (should_override)
            set_panel_style_class(actors, overview_aware_style(this.settings, this.in_overview()), this.settings);
        else
            set_panel_style_class(actors, null, this.settings);

        this.update_light_text();
    }

    panel_hide_blur_dynamically() {
        if (this.settings.panel.OVERRIDE_BACKGROUND
            && this.settings.panel.OVERRIDE_BACKGROUND_DYNAMICALLY
            && this.settings.panel.OVERRIDE_BACKGROUND_DYNAMICALLY_MODE === 0)
            this.hide();
        else
            this.show();
    }

    proximity_hide(actors) {
        set_panel_style_class(actors, unblurred_style(this.settings, this.in_overview()), this.settings);
        actors.widgets.background.hide();
    }

    proximity_show(actors) {
        if (this.settings.panel.UNBLUR_IN_OVERVIEW && this.in_overview()) {
            set_panel_style_class(actors, TRANSPARENT_PANEL_STYLE, this.settings);
            actors.widgets.background.hide();
            return;
        }

        set_panel_style_class(actors, panel_style(this.settings), this.settings);
        actors.widgets.background.show();
    }

    in_overview() {
        if (this.hidetopbar_active && this.settings.panel.UNBLUR_IN_OVERVIEW)
            return this._in_overview;
        return this._in_overview || Main.overview.visible;
    }

    update_light_text() {
        update_light_text(
            this.actors_list,
            this.settings.panel.FORCE_LIGHT_TEXT,
            this.settings.panel.MATCH_THEME_IN_OVERVIEW,
            this.in_overview()
        );
    }

    panel_hide_blur_startup() {
        if (this.is_unblurred_by_overview())
            this.hide();
    }

    update_pipeline() {
        const pipeline_id = get_pipeline_id(this.settings.panel);
        this.actors_list.forEach(actors => {
            if (actors.static_blur)
                actors.widgets.background.setPipeline(pipeline_id);
            else
                actors.pipeline.change_pipeline_to(pipeline_id);
        });
    }

    update_corner_radius() {
        this.actors_list.forEach(actors => {
            if (actors.static_blur)
                actors.widgets.background.updateCorners();
            else
                actors.pipeline.set_corner_radius(this.settings.panel.CORNER_RADIUS);
            this.set_should_override_panel(actors, actors.should_override);
        });
    }

    show() {
        this.actors_list.forEach(actors => {
            actors.widgets.background.show();
            this.set_should_override_panel(actors, actors.should_override);
        });
    }

    /// Only a static blur fades, as a dynamic one would darken the overview it blurs a second time.
    hide(fade = false) {
        this.actors_list.forEach(actors => {
            if (fade && actors.static_blur)
                fade_panel_background(actors, 0, () => actors.widgets.background.hide());
            else
                actors.widgets.background.hide();
            if (this.settings.panel.OVERRIDE_BACKGROUND) {
                const target_style = overview_aware_style(this.settings, this.in_overview());
                set_panel_style_class(actors, target_style, this.settings);
            }
        });
        this.update_light_text();
    }

    // IMPORTANT: do never call this in a mutable `this.actors_list.forEach`
    destroy_blur(actors) {
        const size_update_id = this.queued_updates.get(actors);
        if (size_update_id) {
            global.compositor.get_laters().remove(size_update_id);
            this.queued_updates.delete(actors);
        }

        actors.signal_records.forEach(({ actor, ids }) =>
            ids.forEach(id => this.connections.disconnect(actor, id))
        );
        actors.signal_records = [];

        actors.widgets.panel_box.remove_style_class_name("panel-light-text");
        actors.widgets.panel_box.remove_style_class_name("bms-panel-overview-light-theme");
        set_panel_style_class(actors, null, this.settings);

        if (!actors.static_blur) {
            actors.pipeline.destroy();
            actors.bg_manager.destroy();
        }
        actors.widgets.background_group.destroy();

        this.actors_list.splice(this.actors_list.indexOf(actors), 1);
        this.update_workspace_shadows();
    }

    disable() {
        this._log("removing blur from top panel");

        this.disconnect_from_windows_and_overview();

        update_light_text(this.actors_list, false);

        [...this.actors_list].forEach(actors => this.destroy_blur(actors));

        this.discovery.disable();
        this.clear_visibility_update();
        this.clear_panel_border_radius_update();

        this._dirty = true;

        this.connections.disconnect_all();
        this.watched_panels = null;

        this.enabled = false;
    }

    _log(str) {
        if (this.settings.DEBUG)
            console.log(`[Blur my Shell > panel]        ${str}`);
    }
};
