import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { BackgroundManager } from 'resource:///org/gnome/shell/ui/background.js';
import { ControlsState } from 'resource:///org/gnome/shell/ui/overviewControls.js';

import { Pipeline } from '../../pipelines/pipeline.js';
import { StaticBlur, pipelineExtends, pipelineFollowsSurface } from '../../render/static_blur/static_blur.js';
import { blurs_on_proximity } from './panel_style.js';

// bring the blur back before the expanding window previews reach the panel
const PANEL_BLUR_FULL_STATE = 0.5;
// the expanding workspace shadow reaches the panel near the desktop end of the transition
const WORKSPACE_SHADOW_CUTOFF = 0.25;
const HIDE_WORKSPACE_SHADOW = 'bms-hide-workspace-shadow';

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
        this.workspace_shadows_hidden = false;
    }

    connect(connections, hidetopbar_active, on_overview_changed) {
        const unblur = this.settings.panel.UNBLUR_IN_OVERVIEW;
        const controls = Main.overview._overview.controls;
        const adjustment = controls._stateAdjustment;
        this.hidetopbar_active = hidetopbar_active;
        let in_overview;
        const update_overview = () => {
            this.update_workspace_shadows(adjustment);
            in_overview = hidetopbar_active && unblur ? in_app_grid() : Main.overview.visible;
            on_overview_changed(in_overview);
        };
        connections.connect(Main.overview, ['showing', 'shown', 'hiding'], update_overview);
        connections.connect(Main.overview, 'hidden', () => {
            for (const actors of this.actors_list)
                this.destroy_background(actors);
            update_overview();
        });
        connections.connect(adjustment, 'notify::value', () => {
            this.update_workspace_shadows(adjustment);
            if (unblur && hidetopbar_active) {
                if (in_app_grid() !== in_overview)
                    update_overview();
                return;
            }
            for (const actors of this.actors_list) {
                if (!actors.static_blur && this.update_opacity(actors))
                    actors.overview_background?.update_geometry();
            }
        });
        connections.connect(this.settings.settings, 'changed::pipelines', () => this.refresh_backgrounds());
        if (unblur && hidetopbar_active)
            connections.connect(controls._appDisplay, ['show', 'hide'], update_overview);
        update_overview();
    }

    update_panel(actors) {
        this.refresh_background(actors);
        this.sync_workspace_shadows();
    }

    update_workspace_shadows(adjustment) {
        const { currentState, initialState, finalState } = adjustment.getStateTransitionParams();
        const extent = Math.max(initialState, finalState, ControlsState.WINDOW_PICKER);
        const hidden = Main.overview.visible
            && (initialState === ControlsState.HIDDEN || finalState === ControlsState.HIDDEN)
            && currentState <= extent * WORKSPACE_SHADOW_CUTOFF;
        if (hidden !== this.workspace_shadows_hidden)
            this.sync_workspace_shadows(hidden);
    }

    sync_workspace_shadows(hidden = this.workspace_shadows_hidden) {
        if (!hidden && !this.workspace_shadows_hidden)
            return;
        this.workspace_shadows_hidden = hidden;

        const { _workspacesViews } = Main.overview._overview.controls._workspacesDisplay;
        for (const [monitor, view] of _workspacesViews.entries()) {
            const hide = hidden && this.actors_list.some(actors =>
                !actors.static_blur && actors.monitor.index === monitor
                && actors.widgets.background.mapped);
            if (hide && !view.has_style_class_name(HIDE_WORKSPACE_SHADOW))
                view.add_style_class_name(HIDE_WORKSPACE_SHADOW);
            else if (!hide && view.has_style_class_name(HIDE_WORKSPACE_SHADOW))
                view.remove_style_class_name(HIDE_WORKSPACE_SHADOW);
        }
    }

    update_opacity(actors) {
        const { background } = actors.widgets;
        const panel = this.settings.panel;
        const handoff = actors.overview_background;
        let opacity = blurs_on_proximity(this.settings) && actors.should_override ? 0 : 255;
        let live_opacity;
        if (opacity && Main.overview.visible) {
            if (panel.UNBLUR_IN_OVERVIEW && this.hidetopbar_active) {
                opacity = in_app_grid() ? 0 : 255;
            } else if (panel.UNBLUR_IN_OVERVIEW || handoff?.can_share_wallpaper(actors.pipeline.pipelineId)) {
                const { _stateAdjustment: adjustment } = Main.overview._overview.controls;
                live_opacity = Math.round(255 * Math.clamp(
                    (ControlsState.WINDOW_PICKER - adjustment.value)
                        / (ControlsState.WINDOW_PICKER - PANEL_BLUR_FULL_STATE),
                    0, 1
                ));
                if (panel.UNBLUR_IN_OVERVIEW)
                    opacity = live_opacity;
            }
        }

        live_opacity ??= opacity;
        actors.pipeline.set_content_opacity(live_opacity);
        if (handoff)
            handoff.sharp.visible = handoff.layer.visible && live_opacity > 0;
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
        if (monitor) {
            actors.overview_background ??= new PanelOverviewBackground(
                panel_backdrop_group, monitor, actors.widgets, pipeline_id,
                () => this.update_opacity(actors)
            );
            // with the blur removed in the overview, the panel shows the overview wallpaper alone
            const panel_pipeline_id = this.settings.panel.UNBLUR_IN_OVERVIEW
                ? pipeline_id
                : actors.pipeline.pipelineId;
            actors.overview_background.set_pipelines(pipeline_id, panel_pipeline_id);
        }
        this.update_opacity(actors);
        actors.overview_background?.update_geometry();
    }

    destroy_background(actors) {
        actors.overview_background?.destroy();
        actors.overview_background = null;
    }
}

class PanelOverviewBackground {
    constructor(group, monitor, widgets, pipelineId, on_geometry_changed) {
        this.monitor = monitor;
        this.widgets = widgets;
        this.on_geometry_changed = on_geometry_changed;
        this.above_work_area = false;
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
        this.pipelineId = pipelineId;
        this.added = new Pipeline(
            global.blur_my_shell._effects_manager, this.blurred.pipelinesManager, pipelineId
        );

        widgets.background.insert_child_at_index(this.layer, 0);
    }

    /// A panel pipeline adding a tint to the overview's pipeline blurs the wallpaper the same way,
    /// so the layer draws the tint over the overview's blurred wallpaper.
    set_pipelines(overview_pipeline_id, panel_pipeline_id) {
        this.blurred.setPipeline(overview_pipeline_id);
        const pipelines = this.blurred.pipelinesManager;
        const overview = pipelines.get_pipeline(overview_pipeline_id);
        const extends_overview = pipelineExtends(
            pipelines.get_pipeline(panel_pipeline_id), overview,
            global.blur_my_shell._effects_manager.PIPELINE_EFFECTS
        );
        const pipelineId = extends_overview ? panel_pipeline_id : overview_pipeline_id;
        const first_effect = overview.effects.length;
        const unchanged = pipelineId === this.pipelineId && first_effect === this.added.first_effect;
        if (this.added.actor && unchanged)
            return;

        this.pipelineId = pipelineId;
        this.added.first_effect = first_effect;
        this.added.set_pipeline_id(pipelineId);
        this.added.attach_pipeline_to_actor(this.layer);
    }

    can_share_wallpaper(pipelineId) {
        return this.layer.visible && this.above_work_area && pipelineId === this.pipelineId
            && !pipelineFollowsSurface(this.blurred.pipelinesManager.get_pipeline(pipelineId));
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

        // a panel over the workspace can still have live content behind it in the overview
        const layout = Main.layoutManager;
        this.above_work_area = this.widgets.panel_box === layout.panelBox
            && this.monitor === layout.primaryMonitor
            && y + height <= layout.getWorkAreaForMonitor(this.monitor.index).y;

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
        this.layer.visible = visible;
        this.on_geometry_changed();
    }

    destroy() {
        if (this.geometry_update_id)
            global.compositor.get_laters().remove(this.geometry_update_id);
        this.added.destroy();
        this.manager.destroy();
        this.sharp.destroy();
        this.layer.destroy();
    }
}
