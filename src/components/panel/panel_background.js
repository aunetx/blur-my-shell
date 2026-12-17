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

    panel_box.insert_child_at_index(background_group, 0);
    return { background, background_group, bg_manager, pipeline, static_blur };
}

/// Moves the blur under the panel, returning false if the panel isn't allocated yet.
export function place_panel_background(actors) {
    const geometry_actor = actors.widgets.panel;
    const { panel_box, wrapper, background } = actors.widgets;

    // complete pending layout before reading geometry
    panel_box.get_allocation_box();
    geometry_actor.get_allocation_box();
    const [width, height] = panel_box.get_size();
    const [geometry_width, geometry_height] = geometry_actor.get_size();

    if (!width || !height || !geometry_width || !geometry_height)
        return false;

    if (actors.static_blur) {
        // the static blur shows the whole monitor background, clipped to the panel
        const monitor = Main.layoutManager.findMonitorForActor(geometry_actor);
        if (!monitor)
            return false;

        const [p_x, p_y] = panel_box.get_position();
        const [p_p_x, p_p_y] = panel_box.get_parent().get_position();

        let g_x, g_y;
        if (actors.is_dtp_panel) {
            const [w_x, w_y] = wrapper.get_position();
            const [pan_x, pan_y] = geometry_actor.get_position();
            g_x = w_x + pan_x;
            g_y = w_y + pan_y;
        } else {
            [g_x, g_y] = geometry_actor.get_position();
        }

        const x = p_x + p_p_x - monitor.x + g_x;
        const y = p_y + p_p_y - monitor.y + g_y;
        background.set_clip(
            Math.floor(x), Math.floor(y), Math.ceil(geometry_width), Math.ceil(geometry_height)
        );
        background.x = g_x - x;
        background.y = g_y - y;
    }

    // in the coordinates of the groups added to the panel box
    const [x, y] = actors.is_dtp_panel
        ? [wrapper.x + geometry_actor.x, wrapper.y + geometry_actor.y]
        : [geometry_actor.x, geometry_actor.y];
    if (!actors.static_blur) {
        background.x = x;
        background.y = y;
        background.width = geometry_width;
        background.height = geometry_height;
    }
    actors.gradient?.set_geometry(x, y, geometry_width, geometry_height);

    return true;
}

/// Fades the blur in step with the overview, which fades the panel's own background.
export function fade_panel_background(actors, opacity, onComplete) {
    // a new fade replaces the fade out of the blur after the overview
    actors.fading_out = false;
    actors.widgets.background_group.ease({
        opacity,
        duration: ANIMATION_TIME,
        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        onComplete,
    });
}

export function reset_panel_background_fade(actors) {
    const { background_group } = actors.widgets;
    actors.fading_out = false;
    background_group.remove_all_transitions();
    background_group.opacity = 255;
}
