import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as WorkspaceAnimation from 'resource:///org/gnome/shell/ui/workspaceAnimation.js';
import { lerp } from 'resource:///org/gnome/shell/misc/util.js';

import { Connections } from '../../conveniences/connections.js';
import { connect_system_style_changes, get_pipeline_id } from '../../conveniences/style.js';
import { is_desktop_window } from '../../conveniences/window.js';
import { StaticBlur } from '../../render/static_blur/static_blur.js';

function front_window(workspace, monitor_index) {
    const windows = workspace.list_windows().filter(window =>
        window.get_monitor() === monitor_index && !window.minimized
        && window.get_window_type() === Meta.WindowType.NORMAL && !is_desktop_window(window)
    );
    // A menu or another monitor may have focus. Use this workspace's stacking
    // order in that case, and for the other end of a workspace swipe.
    const focused = global.display.focus_window;
    if (windows.includes(focused))
        return focused;
    return global.display.sort_windows_by_stacking(windows).at(-1);
}

function is_maximized(window) {
    return window && !window.is_fullscreen()
        && (window.is_maximized?.() ?? (window.maximized_horizontally && window.maximized_vertically));
}

/// Continue the wallpaper behind the fixed dock without extending its input region.
export class DockStrip {
    constructor(dock, monitor, settings) {
        this.dock = dock;
        this.overview_settings = settings.overview;
        this.monitor_index = monitor.index;
        this.connections = new Connections();
        this.background = new StaticBlur({
            name: 'bms-dock-wallpaper-strip',
            monitorIndex: monitor.index,
            pipelineId: get_pipeline_id(settings.overview),
        });

        // The shell can dispose of the parent before the dock at shutdown.
        this.background.connect('destroy', () => {
            this.clear_clip();
            this.connections.disconnect_all();
            this.background = null;
        });

        const update_pipeline = () => this.background.setPipeline(get_pipeline_id(settings.overview));
        connect_system_style_changes(this.connections, update_pipeline);
        this.connections.connect(settings.overview.settings, [
            'changed::pipeline', 'changed::pipeline-auto-mode', 'changed::pipeline-light', 'changed::pipeline-dark',
        ], update_pipeline);

        const update = () => this.update_visibility();
        this.connections.connect(global.window_manager,
            ['map', 'destroy', 'minimize', 'unminimize', 'size-changed', 'switch-workspace'], update);
        this.connections.connect(global.display,
            ['window-entered-monitor', 'window-left-monitor', 'restacked', 'notify::focus-window'], update);
        this.connections.connect(global.workspace_manager, 'active-workspace-changed', update);
        this.connections.connect(dock, 'notify::mapped', update);
        this.connections.connect(Main.overview, ['showing', 'hiding', 'hidden', 'shown'], update);
        this.adjustment = Main.overview._overview.controls._stateAdjustment;
        this.connections.connect(this.adjustment, 'notify::value', () => this.update_transition());

        // MonitorGroup covers window_group during a swipe, even without overview blur.
        this.connections.connect(Main.uiGroup, 'child-added', (_, actor) => {
            if (WorkspaceAnimation.MonitorGroup && actor instanceof WorkspaceAnimation.MonitorGroup
                && actor.index === this.monitor_index)
                this.follow_switch(actor);
        });
        this.update_visibility();
    }

    set_geometry(monitor, top, height) {
        this.background.set_position(monitor.x, monitor.y);
        this.top = top;
        this.height = height;
        this.width = monitor.width;
        if (!this.switch_group)
            this.slide(0);
    }

    // Move the wallpaper with its workspace, clipping it at this monitor's edges.
    slide(offset) {
        const x = Math.clamp(Math.round(offset), -this.width, this.width);
        this.background.translation_x = x;
        this.background.set_clip(Math.max(0, -x), this.top, this.width - Math.abs(x), this.height);
    }

    follow_switch(group) {
        const points = group.getSnapPoints();
        if (!points.length)
            return;

        // Only inspect windows once per switch. A gesture can reverse or be cancelled.
        const opacity = points.map(point =>
            is_maximized(front_window(group.findClosestWorkspace(point), this.monitor_index)) ? 255 : 0
        );
        const horizontal = global.workspace_manager.layout_rows !== -1;
        const direction = group.get_text_direction() === Clutter.TextDirection.RTL ? -1 : 1;
        this.switch_group = group;
        const sync = () => {
            const pos = group.progress;
            const next = points.findIndex(point => point >= pos);
            if (next <= 0) {
                this.slide(0);
                this.background.opacity = next === 0 ? opacity[0] : opacity[opacity.length - 1];
                return;
            }
            // Between maximized windows the strip stays in place, just like the dock.
            if (horizontal && opacity[next - 1] !== opacity[next]) {
                const point = opacity[next] ? points[next] : points[next - 1];
                this.slide(direction * (point - pos) * group.baseDistance);
                this.background.opacity = 255;
                return;
            }

            this.slide(0);
            const fraction = (pos - points[next - 1]) / (points[next] - points[next - 1]);
            this.background.opacity = Math.round(lerp(opacity[next - 1], opacity[next], fraction));
        };

        this.connections.connect(group, 'notify::progress', sync);
        this.connections.connect(group, 'destroy', () => {
            this.switch_group = null;
            this.slide(0);
            this.update_visibility();
        });
        this.update_visibility();
        sync();
    }

    update_visibility() {
        const actor = this.background;
        const overlay = this.switch_group || Main.overview.visible;
        const parent = overlay ? Main.uiGroup : global.window_group;
        if (actor.get_parent() !== parent) {
            actor.get_parent()?.remove_child(actor);
            if (overlay)
                parent.insert_child_below(actor, this.dock);
            else
                parent.insert_child_above(actor, Main.layoutManager._backgroundGroup);
        }

        // Moving a window to this workspace need not change focus or stacking.
        const workspace = global.workspace_manager.get_active_workspace();
        if (workspace !== this.workspace) {
            if (this.workspace)
                this.connections.disconnect_all_for(this.workspace);
            this.workspace = workspace;
            this.connections.connect(workspace, ['window-added', 'window-removed'],
                () => this.update_visibility());
        }

        const window = front_window(workspace, this.monitor_index);
        if (window !== this.window) {
            if (this.window)
                this.connections.disconnect_all_for(this.window);
            this.window = window;
            if (window)
                this.connections.connect(window, [
                    'notify::maximized-horizontally', 'notify::maximized-vertically',
                    'notify::fullscreen', 'notify::minimized',
                ], () => this.update_visibility());
        }

        actor.visible = this.dock.mapped && (!!this.switch_group || !!is_maximized(window));
        this.update_transition();
    }

    update_transition() {
        const progress = Math.clamp(this.adjustment.value, 0, 1);
        if (!this.switch_group)
            this.background.opacity = Math.round(255 * (1 - progress));

        // Read the preview after layout, while the picker is zooming. The app
        // grid and the settled overview keep their normal workspace bounds.
        const tracking = !this.switch_group && this.background.visible
            && this.overview_settings.BLUR && progress > 0 && progress < 1;
        if (tracking && !this.paint_id)
            this.paint_id = this.connections.connect(global.stage, 'before-paint', () => this.follow_preview());
        else if (!tracking && this.paint_id) {
            this.connections.disconnect(global.stage, this.paint_id);
            this.paint_id = 0;
            this.clear_clip();
        }
    }

    follow_preview() {
        const display = Main.overview._overview.controls._workspacesDisplay;
        const view = display?._workspacesViews?.[this.monitor_index];
        const workspace = view?.getActiveWorkspace?.();
        const wallpaper = workspace?._background;
        if (this.clipped && this.clipped !== wallpaper)
            this.clear_clip();
        if (!wallpaper?.mapped || (!this.clipped && wallpaper.has_clip))
            return;

        // Only trim the wallpaper. Window icons and titles paint above it.
        const windows = workspace._windows;
        const edge = windows?.length === 1 ? windows[0] : workspace._container;
        if (!edge?.mapped) {
            this.clear_clip();
            return;
        }
        const bottom = edge.get_transformed_position()[1] + edge.get_transformed_size()[1];
        const height = wallpaper.get_transformed_size()[1];
        const visible = bottom - wallpaper.get_transformed_position()[1];
        if (height <= 0 || visible <= 0 || visible >= height) {
            this.clear_clip();
            return;
        }
        if (!this.clipped) {
            this.clipped = wallpaper;
            this.connections.connect(wallpaper, 'destroy', () => this.clipped = null);
        }
        const clip_height = visible * wallpaper.height / height;
        const [, , width, old_height] = wallpaper.get_clip();
        if (width !== wallpaper.width || Math.abs(old_height - clip_height) > 0.01)
            wallpaper.set_clip(0, 0, wallpaper.width, clip_height);
    }

    clear_clip() {
        if (!this.clipped)
            return;
        this.connections.disconnect_all_for(this.clipped);
        this.clipped.remove_clip();
        this.clipped = null;
    }

    destroy() {
        this.background?.destroy();
    }
}
