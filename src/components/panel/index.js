import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { Connections } from '../../conveniences/connections.js';
import { is_extension_active } from '../../conveniences/extensions.js';
import {
    connect_system_style_changes,
    get_pipeline_id,
} from '../../conveniences/style.js';
import { DynamicPanelOverview, in_app_grid } from './overview_background.js';
import { PanelDiscovery } from './panel_discovery.js';
import {
    create_panel_background,
    fade_panel_background,
    place_panel_background,
    reset_panel_background_fade,
} from './panel_background.js';
import { get_proximity_windows, has_window_near_panel } from './window_proximity.js';
import { PanelGradient } from './panel_gradient.js';
import {
    overview_aware_style,
    hides_blur,
    proximity_mode,
    ProximityMode,
    unblurred_away_from_windows,
    panel_corners_follow_proximity,
    set_overview_transition,
    set_panel_style_class,
    unblurred_style,
    update_light_text,
    update_panel_border_radius,
} from './panel_style.js';

const HIDETOPBAR_UUID = 'hidetopbar@mathieu.bidon.ca';

export const PanelBlur = class PanelBlur {
    constructor(connections, settings, effects_manager, overview_blur) {
        this.connections = connections;
        this.window_connections = new Connections();
        this.window_signal_ids = new Map();
        this.settings = settings;
        this.effects_manager = effects_manager;
        this.actors_list = [];
        this.dynamic_overview = new DynamicPanelOverview(settings, overview_blur, this.actors_list);
        this.queued_updates = new Map();
        this.discovery = new PanelDiscovery(connections, settings, panel => this.maybe_blur_panel(panel));
        this.visibility_update_id = 0;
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
        if (this.settings.panel.STATIC_BLUR)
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
                this.dynamic_overview.refresh_backgrounds();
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
            gradient: new PanelGradient(panel_box),
            fading_out: false,
            radius_style: null,
            last_target_class: null,
            static_blur,
            monitor,
            bg_manager,
            pipeline,
            overview_background: null,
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
        if (!static_blur) {
            this.connect_actor_signals(actors, background, 'notify::mapped',
                () => this.dynamic_overview.sync_workspace_shadows());
            const queue_geometry = () => actors.overview_background?.queue_geometry();
            this.connect_actor_signals(actors, panel, 'notify::mapped', queue_geometry);
            for (const actor of [panel_box.get_parent(), panel_box, wrapper, panel].filter(Boolean)) {
                this.connect_actor_signals(actors, actor,
                    ['notify::translation-x', 'notify::translation-y', 'notify::scale-x',
                        'notify::scale-y', 'notify::opacity'],
                    queue_geometry);
            }
        }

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
        // the overview resets the inline style of the panel when it hides, which holds its corners
        this.connect_actor_signals(actors,
            panel,
            'notify::style',
            _ => update_panel_border_radius(actors, actors.last_target_class, this.settings)
        );
        // discovery can run in BEFORE_REDRAW, deferring geometry again would miss this frame
        this.update_size(actors);
        this.update_visibility();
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
        if (!this.settings.panel.STATIC_BLUR) {
            this.dynamic_overview.connect(this.window_connections, this.hidetopbar_active, in_overview => {
                this._in_overview = in_overview;
                this.update_visibility();
            });
            return;
        }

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

        const entered = () => {
            this._in_overview = true;
            this.hide();
        };
        // only the blur goes back, the style is computed once to avoid a transition through an
        // intermediate style, like the theme background flashing transparent
        const left = () => {
            this._in_overview = false;
            if (!unblurred_away_from_windows(this.settings))
                this.actors_list.forEach(actors => actors.widgets.background.show());
            this.update_visibility();
        };

        if (this.hidetopbar_active) {
            const controls = Main.overview._overview.controls;
            this._in_overview = in_app_grid();
            const update = () => {
                if (in_app_grid() === this._in_overview)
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
                this.actors_list.forEach(actors => {
                    if (!this.settings.panel.OVERRIDE_BACKGROUND_DYNAMICALLY)
                        actors.widgets.background.show();
                    fade_panel_background(actors, 255);
                });
                this.update_visibility();
            });
            this.window_connections.connect(Main.overview, 'hidden', () => {
                left();
                // a panel that is never blurred has no blur to fade out
                if (proximity_mode(this.settings) === ProximityMode.TRANSPARENT)
                    return;
                this.actors_list
                    .filter(actors => !actors.widgets.background.visible)
                    .forEach(actors => this.fade_out_overview_blur(actors));
            });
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
        // the fade can be over already, when the panel isn't mapped or animations are disabled
        actors.fading_out = Boolean(actors.widgets.background_group.get_transition('opacity'));
    }

    /// Hide Top Bar shows the panel above the overview, so only the app grid unblurs it
    is_unblurred_by_overview() {
        if (!this.settings.panel.UNBLUR_IN_OVERVIEW)
            return false;
        return this.in_overview()
            || (!this.hidetopbar_active && this.discovery.main_panel?.has_style_pseudo_class('overview'));
    }

    /// Connect to windows disable transparency when a window is too close
    connect_to_windows() {
        if (
            this.settings.panel.OVERRIDE_BACKGROUND
            && (this.settings.panel.OVERRIDE_BACKGROUND_DYNAMICALLY || this.settings.panel.NO_CORNER_ON_PROXIMITY)
        ) {
            if (this.settings.panel.STATIC_BLUR
                && (!this.settings.panel.UNBLUR_IN_OVERVIEW || this.hidetopbar_active))
                this.window_connections.connect(Main.overview, ['showing', 'hiding'],
                    () => this.update_visibility()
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

        if (!this.settings.panel.STATIC_BLUR)
            return;

        if (this.is_unblurred_by_overview())
            this.hide();
        else if (!this.settings.panel.OVERRIDE_BACKGROUND_DYNAMICALLY)
            this.show();
    }

    /// Disconnect all the connections created by connect_to_windows
    disconnect_from_windows_and_overview() {
        this.window_connections.disconnect_all();
        this.dynamic_overview.sync_workspace_shadows(false);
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

    /// Update the visibility of the blur effect
    update_visibility() {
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
        this.update_panel_background_style(actors);

        const panel = this.settings.panel;
        const square_corners = panel_corners_follow_proximity(this.settings) && !should_override;

        if (actors.static_blur)
            actors.widgets.background.setStraightCorners(square_corners);
        else
            actors.pipeline.set_straight_corners(square_corners);

        const { background, background_group } = actors.widgets;
        if (!actors.static_blur)
            this.dynamic_overview.update_panel(actors);
        else if (this.is_unblurred_by_overview()) {
            if (!background_group.get_transition('opacity'))
                background.hide();
        } else if (unblurred_away_from_windows(this.settings) && !actors.fading_out)
            // the blur fading out after the overview hides itself once done
            background.visible = !hides_blur(this.settings, should_override);

        this.update_light_text();
    }

    update_panel_background_style(actors, force_override = false) {
        const panel = this.settings.panel;
        const overview_transition = panel.UNBLUR_IN_OVERVIEW
            && !this.hidetopbar_active && Main.overview.visible;
        const in_overview = overview_transition ? Main.overview.visibleTarget : this.in_overview();
        const mode = proximity_mode(this.settings);
        let style;
        if (!panel.OVERRIDE_BACKGROUND)
            style = null;
        else if (force_override || mode === null)
            style = overview_aware_style(this.settings, in_overview);
        else if (mode !== ProximityMode.BACKGROUND && actors.should_override)
            style = unblurred_style(this.settings, in_overview);
        else if (mode === ProximityMode.BLUR || actors.should_override)
            style = overview_aware_style(this.settings, in_overview);
        else
            style = null;

        set_overview_transition(actors, Boolean(style) && overview_transition);
        set_panel_style_class(actors, style, this.settings);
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
            this.settings.panel.OVERRIDE_BACKGROUND,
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
            else {
                actors.pipeline.change_pipeline_to(pipeline_id);
                this.dynamic_overview.refresh_background(actors);
            }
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
            this.update_panel_background_style(actors, true);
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
        set_overview_transition(actors, false);
        set_panel_style_class(actors, null, this.settings, false);

        if (!actors.static_blur) {
            this.dynamic_overview.destroy_background(actors);
            actors.pipeline.destroy();
            actors.bg_manager.destroy();
        }
        actors.widgets.background_group.destroy();
        actors.gradient.destroy();

        this.actors_list.splice(this.actors_list.indexOf(actors), 1);
        this.dynamic_overview.sync_workspace_shadows();
    }

    disable() {
        this._log("removing blur from top panel");

        this.disconnect_from_windows_and_overview();

        update_light_text(this.actors_list, false);

        [...this.actors_list].forEach(actors => this.destroy_blur(actors));

        this.discovery.disable();
        this.clear_visibility_update();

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
