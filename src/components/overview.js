import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { lerp } from 'resource:///org/gnome/shell/misc/util.js';

import { WorkspaceBackground } from 'resource:///org/gnome/shell/ui/workspace.js';
const wb_proto = WorkspaceBackground.prototype;

import { WorkspaceAnimationController } from 'resource:///org/gnome/shell/ui/workspaceAnimation.js';
const wac_proto = WorkspaceAnimationController.prototype;

import { StaticBlur } from '../render/static_blur/static_blur.js';
import {
    get_component_style,
    get_pipeline_id,
    connect_system_style_changes,
} from '../conveniences/style.js';

const OVERVIEW_COMPONENTS_STYLE = [
    "overview-components-light",
    "overview-components-dark",
    "overview-components-transparent"
];


export const OverviewBlur = class OverviewBlur {
    constructor(connections, settings, on_backgrounds_changed) {
        this.connections = connections;
        this.settings = settings;
        this.on_backgrounds_changed = on_backgrounds_changed;
        this.overview_background_group = null;
        this.animation_background_group = null;
        this.panel_backdrop_group = null;
        this.pipeline_id = null;
        this.enabled = false;
        this.proto_patched = false;
        this.patch_generation = 0;
        this.active_patch_generation = null;
    }

    enable() {
        if (this.enabled)
            return;

        this._log("blurring overview");
        this.enabled = true;

        this.overview_background_group = new Meta.BackgroundGroup(
            { name: 'bms-overview-backgroundgroup' }
        );
        this.animation_background_group = new Meta.BackgroundGroup(
            { name: 'bms-animation-backgroundgroup' }
        );
        this.panel_backdrop_group = new Clutter.Actor({
            name: 'bms-overview-panel-backdrops',
            layout_manager: new Clutter.FixedLayout(),
        });
        this.overview_background_group.add_child(this.panel_backdrop_group);

        Main.uiGroup.add_style_class_name("blurred-overview");

        this.update_components_classname();

        this.update_backgrounds();

        this.connections.connect(Main.layoutManager, 'monitors-changed',
            _ => this.update_backgrounds()
        );

        connect_system_style_changes(this.connections, () => {
            this.update_components_classname();
            if (this.settings.overview.PIPELINE_AUTO_MODE)
                this.update_pipeline();
        });

        this.patch_workspace_switch();
        this.patch_workspace_background();
    }

    patch_workspace_switch() {
        if (this.proto_patched)
            return;

        this._original_PrepareSwitch = wac_proto._prepareWorkspaceSwitch;
        this._original_FinishSwitch = wac_proto._finishWorkspaceSwitch;
        const originalPrepareSwitch = this._original_PrepareSwitch;
        const originalFinishSwitch = this._original_FinishSwitch;
        const generation = ++this.patch_generation;
        this.active_patch_generation = generation;

        const overview_blur = this;
        this._patched_PrepareSwitch = function (...params) {
            const had_switch = !!this._switchData;
            const result = originalPrepareSwitch.apply(this, params);
            if (
                overview_blur.enabled
                && overview_blur.active_patch_generation === generation
                && !had_switch
            )
                overview_blur.prepare_workspace_switch(
                    this._switchData.monitors.map(group => group.index)
                );
            return result;
        };
        this._patched_FinishSwitch = function (...params) {
            const result = originalFinishSwitch.apply(this, params);
            if (
                overview_blur.enabled
                && overview_blur.active_patch_generation === generation
            )
                overview_blur.finish_workspace_switch();
            return result;
        };

        wac_proto._prepareWorkspaceSwitch = this._patched_PrepareSwitch;
        wac_proto._finishWorkspaceSwitch = this._patched_FinishSwitch;
        this.proto_patched = true;
    }

    /// Replaces the hardcoded corner radius of the workspaces in the overview
    /// with the one from the settings.
    patch_workspace_background() {
        if (this._original_updateBorderRadius)
            return;

        const original_update = wb_proto._updateBorderRadius;
        this._original_updateBorderRadius = original_update;

        const overview_blur = this;
        this._patched_updateBorderRadius = function (...params) {
            if (!overview_blur.enabled)
                return original_update.apply(this, params);

            const radius = overview_blur.settings.overview.WORKSPACE_CORNER_RADIUS;
            const { scaleFactor } = St.ThemeContext.get_for_stage(global.stage);
            this._bgManager.backgroundActor.content.rounded_clip_radius =
                lerp(0, scaleFactor * radius, this._stateAdjustment.value);

            // keep the shadow from the theme in sync with the clipped corners
            const style = `border-radius: ${radius}px;`;
            if (this.get_style() !== style)
                this.set_style(style);
        };

        wb_proto._updateBorderRadius = this._patched_updateBorderRadius;
        this.update_workspace_backgrounds();
    }

    /// Re-applies the corner radius to the already existing workspaces.
    update_workspace_backgrounds() {
        this.get_workspace_backgrounds().forEach(background => {
            if (!this.enabled)
                background.set_style(null);
            background._updateBorderRadius();
        });
    }

    get_workspace_backgrounds(actor = Main.layoutManager.overviewGroup) {
        if (actor instanceof WorkspaceBackground)
            return [actor];
        return actor.get_children().flatMap(
            child => this.get_workspace_backgrounds(child)
        );
    }

    /// The shell only animates the monitors that switch workspaces, which leaves out the other
    /// monitors when workspaces are on the primary display only.
    prepare_workspace_switch(switching_monitors) {
        this._log("prepare workspace switch");
        this.finish_workspace_switch();

        Main.uiGroup.insert_child_above(
            this.animation_background_group,
            global.window_group
        );

        this.animation_background_group.get_children().forEach(background => {
            background.visible = switching_monitors.includes(background.monitorIndex);
        });
    }

    finish_workspace_switch() {
        if (this.animation_background_group?.get_parent() === Main.uiGroup)
            Main.uiGroup.remove_child(this.animation_background_group);
    }

    update_backgrounds() {
        this.remove_background_actors();
        this.pipeline_id = get_pipeline_id(this.settings.overview);
        for (let i = 0; i < Main.layoutManager.monitors.length; i++) {
            this.create_background(i, this.overview_background_group, 'bms-overview-blurred-widget');
            this.create_background(i, this.animation_background_group, 'bms-animation-blurred-widget');
        }
        this.overview_background_group.set_child_above_sibling(this.panel_backdrop_group, null);
        Main.layoutManager.overviewGroup.insert_child_at_index(this.overview_background_group, 0);
        this.connections.connect(Main.layoutManager.overviewGroup, "child-added", (_, child) => {
            if (child !== this.overview_background_group)
                Main.layoutManager.overviewGroup.set_child_at_index(this.overview_background_group, 0);
        });
        this.on_backgrounds_changed();
    }

    update_pipeline() {
        this.pipeline_id = get_pipeline_id(this.settings.overview);
        [this.overview_background_group, this.animation_background_group].forEach(group =>
            group.get_children()
                .filter(background => background !== this.panel_backdrop_group)
                .forEach(background => background.setPipeline(this.pipeline_id))
        );
        this.on_backgrounds_changed();
    }

    create_background(monitor_index, background_group, widget_name) {
        const monitor = Main.layoutManager.monitors[monitor_index];
        const background = new StaticBlur({
            name: widget_name,
            monitorIndex: monitor_index,
            pipelineId: this.pipeline_id,
            wholeMonitor: true,
        });
        background.set_position(monitor.x, monitor.y);
        background_group.add_child(background);
    }

    get_overview_style() {
        return get_component_style(
            this.settings.overview.STYLE_COMPONENTS,
            4
        );
    }

    /// Updates the classname to style overview components with semi-transparent
    /// backgrounds.
    update_components_classname() {
        OVERVIEW_COMPONENTS_STYLE.forEach(
            style => Main.uiGroup.remove_style_class_name(style)
        );

        const OVERVIEW_STYLE = this.get_overview_style();

        if (OVERVIEW_STYLE > 0)
            Main.uiGroup.add_style_class_name(
                OVERVIEW_COMPONENTS_STYLE[OVERVIEW_STYLE - 1]
            );
    }

    remove_background_actors() {
        this.connections.disconnect_all_for(Main.layoutManager.overviewGroup);
        if (this.overview_background_group?.get_parent())
            Main.layoutManager.overviewGroup.remove_child(this.overview_background_group);

        this.overview_background_group?.get_children()
            .filter(background => background !== this.panel_backdrop_group)
            .forEach(background => background.destroy());
        this.animation_background_group?.destroy_all_children();
    }

    disable() {
        this._log("removing blur from overview");
        this.enabled = false;
        this.finish_workspace_switch();
        this.restore_patched_proto();
        this.restore_workspace_background();

        this.on_backgrounds_changed();
        this.panel_backdrop_group = null;
        this.pipeline_id = null;
        this.remove_background_actors();
        this.overview_background_group?.destroy();
        this.overview_background_group = null;
        this.animation_background_group?.destroy();
        this.animation_background_group = null;

        Main.uiGroup.remove_style_class_name("blurred-overview");
        OVERVIEW_COMPONENTS_STYLE.forEach(
            style => Main.uiGroup.remove_style_class_name(style)
        );

        this.connections.disconnect_all();
    }

    restore_patched_proto() {
        if (this.proto_patched) {
            if (wac_proto._prepareWorkspaceSwitch === this._patched_PrepareSwitch)
                wac_proto._prepareWorkspaceSwitch = this._original_PrepareSwitch;
            if (wac_proto._finishWorkspaceSwitch === this._patched_FinishSwitch)
                wac_proto._finishWorkspaceSwitch = this._original_FinishSwitch;
            this.proto_patched = false;
            this.active_patch_generation = null;
            this._patched_PrepareSwitch = null;
            this._patched_FinishSwitch = null;
        }
    }

    restore_workspace_background() {
        if (!this._original_updateBorderRadius)
            return;

        if (wb_proto._updateBorderRadius === this._patched_updateBorderRadius)
            wb_proto._updateBorderRadius = this._original_updateBorderRadius;
        this._original_updateBorderRadius = null;
        this._patched_updateBorderRadius = null;

        this.update_workspace_backgrounds();
    }

    _log(str) {
        if (this.settings.DEBUG)
            console.log(`[Blur my Shell > overview]     ${str}`);
    }
};
