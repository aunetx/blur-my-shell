import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { BackgroundManager } from 'resource:///org/gnome/shell/ui/background.js';
import { ControlsState } from 'resource:///org/gnome/shell/ui/overviewControls.js';

import { StaticBlur } from '../../render/static_blur/static_blur.js';
import { blurs_on_proximity } from './panel_style.js';

// bring the blur back before the expanding window previews reach the panel
const PANEL_BLUR_FULL_STATE = 0.5;

/// The app grid can stay visible off screen once the overview is back to the windows.
export function in_app_grid() {
    const controls = Main.overview._overview.controls;
    return Main.overview.visible
        && controls._stateAdjustment.value > ControlsState.WINDOW_PICKER
        && controls._appDisplay.visible;
}

export class DynamicPanelOverview {
    constructor(settings, overview_blur, actors_list) {
        this.settings = settings;
        this.overview_blur = overview_blur;
        this.actors_list = actors_list;
    }

    connect(connections, hidetopbar_active, on_overview_changed) {
        const unblur = this.settings.panel.UNBLUR_IN_OVERVIEW;
        this.hidetopbar_active = hidetopbar_active;
        let in_overview;
        const update_overview = () => {
            in_overview = hidetopbar_active && unblur ? in_app_grid() : Main.overview.visible;
            on_overview_changed(in_overview);
        };
        connections.connect(Main.overview, ['showing', 'shown', 'hiding'], update_overview);
        connections.connect(Main.overview, 'hidden', () => {
            for (const actors of this.actors_list)
                this.destroy_background(actors);
            update_overview();
        });
        if (unblur) {
            const controls = Main.overview._overview.controls;
            connections.connect(controls._stateAdjustment, 'notify::value', () => {
                if (hidetopbar_active) {
                    if (in_app_grid() !== in_overview)
                        update_overview();
                    return;
                }
                for (const actors of this.actors_list) {
                    if (!actors.static_blur && this.update_opacity(actors))
                        actors.overview_background?.update_geometry();
                }
            });
            if (hidetopbar_active)
                connections.connect(controls._appDisplay, ['show', 'hide'], update_overview);
        }
        update_overview();
    }

    update_panel(actors) {
        this.update_opacity(actors);
        this.refresh_background(actors);
    }

    update_opacity(actors) {
        const { background } = actors.widgets;
        const panel = this.settings.panel;
        let opacity = blurs_on_proximity(this.settings) && actors.should_override ? 0 : 255;
        if (opacity && panel.UNBLUR_IN_OVERVIEW && Main.overview.visible) {
            if (this.hidetopbar_active) {
                opacity = in_app_grid() ? 0 : 255;
            } else {
                const { _stateAdjustment: adjustment } = Main.overview._overview.controls;
                opacity = Math.round(255 * Math.clamp(
                    (ControlsState.WINDOW_PICKER - adjustment.value)
                        / (ControlsState.WINDOW_PICKER - PANEL_BLUR_FULL_STATE),
                    0, 1
                ));
            }
        }

        actors.pipeline.set_content_opacity(opacity);
        const visible = opacity > 0;
        if (visible === background.visible)
            return false;
        background.visible = visible;
        return true;
    }

    refresh_backgrounds() {
        for (const actors of this.actors_list) {
            if (!actors.static_blur)
                this.refresh_background(actors);
        }
    }

    refresh_background(actors) {
        const { enabled, panel_backdrop_group, pipeline_id } = this.overview_blur;
        const monitor = enabled && Main.overview.visible
            ? Main.layoutManager.monitors[actors.monitor.index]
            : null;
        if (actors.overview_background && actors.overview_background.monitor !== monitor)
            this.destroy_background(actors);
        if (!monitor)
            return;

        actors.overview_background ??= new PanelOverviewBackground(
            panel_backdrop_group, monitor, actors.widgets, pipeline_id
        );
        actors.overview_background.blurred.setPipeline(pipeline_id);
        actors.overview_background.update_geometry();
    }

    destroy_background(actors) {
        actors.overview_background?.destroy();
        actors.overview_background = null;
    }
}

class PanelOverviewBackground {
    constructor(group, monitor, widgets, pipelineId) {
        this.monitor = monitor;
        this.widgets = widgets;
        this.geometry_update_id = 0;
        // the overview background is blurred already, and the live panel blur would blur it a
        // second time, so the panel is shown the sharp wallpaper behind it instead
        this.sharp = new Clutter.Actor({
            name: 'bms-overview-panel-wallpaper',
            layout_manager: new Clutter.FixedLayout(),
            visible: false,
        });
        group.add_child(this.sharp);
        this.manager = new BackgroundManager({ container: this.sharp, monitorIndex: monitor.index });

        // after capture, draw the overview wallpaper under the live blur as it fades
        this.layer = new Clutter.Actor({
            name: 'bms-panel-overview-handoff',
            layout_manager: new Clutter.FixedLayout(),
            x_expand: true,
            y_expand: true,
            visible: false,
        });
        this.blurred = new StaticBlur({
            name: 'bms-panel-overview-blurred-wallpaper',
            monitorIndex: monitor.index,
            pipelineId,
            wholeMonitor: true,
        });
        this.layer.add_child(this.blurred);

        widgets.background.insert_child_at_index(this.layer, 0);
    }

    queue_geometry() {
        if (!Main.overview.visible || this.geometry_update_id)
            return;

        this.geometry_update_id = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this.geometry_update_id = 0;
            this.update_geometry();
            return GLib.SOURCE_REMOVE;
        });
    }

    update_geometry() {
        const { panel, background, background_group } = this.widgets;
        if (!background.visible || !panel.mapped || background_group.get_paint_opacity() !== 255) {
            this.set_visible(false);
            return;
        }

        const [x, y] = background.get_transformed_position();
        const [width, height] = background.get_transformed_size();
        const [local_width, local_height] = background.get_size();
        if (!(width > 0 && height > 0 && local_width > 0 && local_height > 0)) {
            this.set_visible(false);
            return;
        }

        const geometry = [x, y, width, height, local_width, local_height];
        if (!this.geometry?.every((value, index) => value === geometry[index])) {
            this.geometry = geometry;
            this.sharp.set_clip(x, y, width, height);
            const scale_x = local_width / width;
            const scale_y = local_height / height;
            this.blurred.set_position((this.monitor.x - x) * scale_x, (this.monitor.y - y) * scale_y);
            this.blurred.set_scale(scale_x, scale_y);
        }
        this.set_visible(true);
    }

    set_visible(visible) {
        this.sharp.visible = visible;
        this.layer.visible = visible;
    }

    destroy() {
        if (this.geometry_update_id)
            global.compositor.get_laters().remove(this.geometry_update_id);
        this.manager.destroy();
        this.sharp.destroy();
        this.layer.destroy();
    }
}
