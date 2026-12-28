import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { ANIMATION_TIME } from 'resource:///org/gnome/shell/ui/overview.js';

import { DynamicPipeline } from '../../render/dynamic_surface.js';
import { StaticBlur } from '../../render/static_blur/static_blur.js';
import { get_pipeline_id } from '../../conveniences/style.js';

/// Creates the blur behind a panel, inserted at the bottom of its panel box.
export function create_panel_background(panel_box, monitor, settings, effects_manager) {
    const background_group = new Meta.BackgroundGroup(
        { name: 'bms-panel-backgroundgroup', width: 0, height: 0 }
    );

    let background;
    let bg_manager = null;
    let pipeline = null;
    const static_blur = settings.panel.STATIC_BLUR;

    if (static_blur) {
        background = new StaticBlur({
            name: 'bms-panel-blurred-widget',
            monitorIndex: monitor.index,
            pipelineId: get_pipeline_id(settings.panel),
            getRadius: () => settings.panel.CORNER_RADIUS,
            getCorners: () => settings.panel.ROUNDED_CORNERS,
        });
        background_group.add_child(background);
    } else {
        pipeline = new DynamicPipeline(
            effects_manager,
            global.blur_my_shell._pipelines_manager,
            get_pipeline_id(settings.panel),
            {
                corner_radius: settings.panel.CORNER_RADIUS,
                get_corners: () => settings.panel.ROUNDED_CORNERS,
            }
        );
        [background, bg_manager] = pipeline.create_background_with_effect(
            background_group, 'bms-panel-blurred-widget'
        );
    }

    // Clutter doesn't invalidate the group's cached paint volume when the background is mapped
    // or unmapped, which leaves the blur culled while it is shown
    background.connect('notify::mapped', () => background_group.invalidate_paint_volume());

    panel_box.insert_child_at_index(background_group, 0);
    return { background, background_group, bg_manager, pipeline, static_blur };
}

/// Moves the blur under the panel, returning false if the panel isn't allocated yet.
export function place_panel_background(actors) {
    const { panel, panel_box, wrapper, background, background_group } = actors.widgets;

    // complete pending layout before reading geometry
    panel_box.get_allocation_box();
    panel.get_allocation_box();
    const [width, height] = panel_box.get_size();
    const [panel_width, panel_height] = panel.get_size();

    if (!width || !height || !panel_width || !panel_height)
        return false;

    let [panel_x, panel_y] = panel.get_position();
    if (wrapper) {
        panel_x += wrapper.x;
        panel_y += wrapper.y;
    }

    const [group_x, group_y] = background_group.get_position();
    if (actors.static_blur) {
        // the static blur shows the whole monitor background, clipped to the panel
        const monitor = Main.layoutManager.findMonitorForActor(panel);
        if (!monitor)
            return false;

        const [box_x, box_y] = panel_box.get_position();
        const [parent_x, parent_y] = panel_box.get_parent().get_position();
        const x = box_x + parent_x - monitor.x;
        const y = box_y + parent_y - monitor.y;
        background.set_clip(
            Math.floor(x + panel_x), Math.floor(y + panel_y),
            Math.ceil(panel_width), Math.ceil(panel_height)
        );
        background.x = -x - group_x;
        background.y = -y - group_y;
    } else {
        background.x = panel_x - group_x;
        background.y = panel_y - group_y;
        background.width = panel_width;
        background.height = panel_height;
    }

    background_group.invalidate_paint_volume();
    return true;
}

/// Fades the blur in step with the overview, which fades the panel's own background.
export function fade_panel_background(actors, opacity, onComplete) {
    actors.widgets.background_group.ease({
        opacity,
        duration: ANIMATION_TIME,
        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        onComplete,
    });
}

export function reset_panel_background_fade(actors) {
    const { background_group } = actors.widgets;
    background_group.remove_all_transitions();
    background_group.opacity = 255;
}
