import Clutter from 'gi://Clutter';
import St from 'gi://St';
import Graphene from 'gi://Graphene';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { Connections } from '../../conveniences/connections.js';
import { get_dock_corners, has_valid_allocation, resolve_dock_target } from './dock_targets.js';
import { get_component_style, get_pipeline_id } from '../../conveniences/style.js';
import { static_dock_pipeline } from './static_pipeline.js';
import { DockStrip } from './dock_strip.js';
import { queue_after_laters } from './stage_update.js';

const DASH_STYLES = [
    "light-dash",
    "dark-dash"
];

const BORDERLESS_STYLE = 'borderless-dash';
const BORDER_OVERRIDE = ' border-color: transparent /* bms-dock-border */ !important;';

const GEOMETRY_SIGNALS = [
    'notify::allocation',
    'notify::position',
    'notify::size',
    'notify::translation-x',
    'notify::translation-y',
    'notify::scale-x',
    'notify::scale-y',
    'notify::opacity',
    'notify::visible',
    'notify::mapped',
];


function dock_border_style(style, hidden) {
    if (!style?.includes('border-color:'))
        return style;

    const original = style.replace(BORDER_OVERRIDE, '');
    return hidden ? original + BORDER_OVERRIDE : original;
}

/// This type of object is created for every dash found, and talks to the main
/// DashBlur thanks to signals.
///
/// This allows to dynamically track the created dashes for each screen.
export class DockSurface {
    constructor(dash_blur, dash_container, target, blur) {
        this.dash_blur = dash_blur;
        this.dash = target.content;
        this.dash_container = dash_container;
        this.dash_background = target.background;
        this.theme_manager = target.theme_manager;
        this.settings = dash_blur.settings;
        this.connections = new Connections();
        this.update_id = 0;
        this.cached_parent = null;

        const schedule_update = () => this.schedule_update();
        this.connections.connect(this.dash, GEOMETRY_SIGNALS, schedule_update);
        const dash_box = this.dash.get_parent();
        if (dash_box !== dash_container)
            this.connections.connect(dash_box, GEOMETRY_SIGNALS, schedule_update);
        if (this.dash_background !== this.dash)
            this.connections.connect(this.dash_background, GEOMETRY_SIGNALS, schedule_update);
        this.connections.connect(
            dash_container,
            [...GEOMETRY_SIGNALS, 'notify::style-class'],
            schedule_update
        );
        // DTD briefly clears its inline style to read the theme colors
        // read the radius after DTD finishes changing the style
        this.connections.connect(this.dash_background, 'style-changed', schedule_update);
        this.connections.connect(St.ThemeContext.get_for_stage(global.stage),
            'notify::scale-factor', schedule_update);
        if (this.theme_manager) {
            this.connections.connect(this.theme_manager, 'updated', () => {
                if (this.dash_background.has_style_class_name(BORDERLESS_STYLE))
                    this.set_dock_border_hidden(true);
                schedule_update();
            });
        }
        this.is_dock = !!target.slider;
        if (this.is_dock) {
            this.connections.connect(global.display, 'workareas-changed', schedule_update);
            this.connections.connect(
                target.slider,
                ['notify::slide-x', 'notify::allocation'],
                schedule_update
            );
        }
        for (const actor of new Set([this.dash, dash_container]))
            this.connections.connect(actor, ['child-added', 'child-removed'],
                () => this.dash_blur.queue_discovery());

        this.set_blur(blur);

        let monitor = Main.layoutManager.findMonitorForActor(dash_container);
        this.current_monitor_index = monitor ? monitor.index : null;

        this.connections.connect(this.dash, 'destroy', () => {
            this.remove_dash_blur();
            this.dash_blur.queue_discovery();
        });
        this.connections.connect(dash_blur, 'remove-dashes', () => this.remove_dash_blur());
        this.connections.connect(dash_blur, 'override-style', () => this.override_style());
        this.connections.connect(dash_blur, 'remove-style', () => this.remove_style());
        this.connections.connect(dash_blur, ['show', 'hide'], () => this.update_visibility());
        this.connections.connect(dash_blur, 'update-size', schedule_update);
        this.connections.connect(dash_blur, 'change-blur-type', () => this.change_blur_type());
        this.connections.connect(dash_blur, 'update-pipeline', () => this.update_pipeline());
        this.update_visibility();
    }

    set_blur({ background, background_group, bg_manager, pipeline, corner_settings }) {
        this.background = background;
        this.background_group = background_group;
        this.bg_manager = bg_manager;
        this.pipeline = pipeline;
        this.corner_settings = corner_settings;
        this.stop_parent_caching();

        this.connections.connect(background_group, 'notify::allocation', () => this.schedule_update());
        // destroyed with its parent, possibly before the dash itself
        this.connections.connect(background_group, 'destroy', () => this.remove_dash_blur());
    }

    /// The native dash always caches its painting offscreen, and would keep showing an old backdrop
    /// through a dynamic blur inside it.
    stop_parent_caching() {
        const parent = this.background_group.get_parent();
        if (this.dash_blur.is_static || parent.offscreen_redirect !== Clutter.OffscreenRedirect.ALWAYS)
            return;

        this.cached_parent = parent;
        parent.offscreen_redirect = Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY;
    }

    restore_parent_caching() {
        if (this.cached_parent)
            this.cached_parent.offscreen_redirect = Clutter.OffscreenRedirect.ALWAYS;
        this.cached_parent = null;
    }

    schedule_update() {
        // keep the pending update, it will read the latest geometry and style
        if (this.update_id)
            return;
        this.update_id = queue_after_laters(() => {
            this.update_id = 0;
            this.update_size();
        });
    }

    clear_pending_update() {
        if (this.update_id) {
            global.stage.disconnect(this.update_id);
            this.update_id = 0;
        }
    }

    // IMPORTANT: do never call this in a mutable `this.dash_blur.dashes.forEach`
    remove_dash_blur() {
        this.connections.disconnect_all();
        this.remove_style_classes();
        this.destroy_dash();
        this.dash_blur.dashes.splice(this.dash_blur.dashes.indexOf(this), 1);
    }

    get_styled_actors() {
        return new Set([this.dash, this.dash_container, this.dash_background]
            .filter(actor => actor instanceof St.Widget));
    }

    override_style() {
        this.remove_style_classes();

        const style_index = get_component_style(
            this.settings.dash_to_dock.STYLE_DASH_TO_DOCK,
            DASH_STYLES
        );
        const style = DASH_STYLES[style_index];

        // Dash to Dock owns its style class list. Replacing it removes the
        // extension's layout and border-radius rules. Add Blur My Shell's
        // visual modifier alongside the native classes instead.
        for (const actor of this.get_styled_actors()) {
            if (style)
                actor.add_style_class_name(style);
            if (actor === this.dash_background && !this.settings.dash_to_dock.SHOW_BORDER)
                actor.add_style_class_name(BORDERLESS_STYLE);
        }
        this.refresh_dock_theme();
    }

    remove_style() {
        this.remove_style_classes();
        this.refresh_dock_theme();
    }

    set_dock_border_hidden(hidden) {
        const transparency = this.theme_manager._transparency;
        for (const key of ['_transparent_style', '_opaque_style']) {
            if (transparency?.[key])
                transparency[key] = dock_border_style(transparency[key], hidden);
        }

        const style = this.dash_background.get_style();
        const updated = dock_border_style(style, hidden);
        if (style !== updated)
            this.dash_background.set_style(updated);
    }

    remove_style_classes() {
        if (this.theme_manager && this.dash_background.has_style_class_name(BORDERLESS_STYLE))
            this.set_dock_border_hidden(false);

        for (const actor of this.get_styled_actors()) {
            DASH_STYLES.forEach(style => actor.remove_style_class_name(style));
            if (actor === this.dash_background)
                actor.remove_style_class_name(BORDERLESS_STYLE);
        }
    }

    // Dash to Dock copies the background's top border to its open side as an inline style, which
    // only follows theme changes, so it has to be recomputed once our style classes changed
    refresh_dock_theme() {
        if (this.theme_manager)
            this.theme_manager.updateCustomTheme();
    }

    update_strip(monitor) {
        const dock = this.dash_container;
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const top = area.y + area.height - monitor.y;
        const height = monitor.height - top;
        if (!this.settings.dash_to_dock.EXTEND_BLUR || !this.is_dock
            || dock.position !== St.Side.BOTTOM || dock.autohideEnabled || dock.intellihideEnabled
            || dock.get_parent() !== Main.uiGroup || this.dash_background.width >= monitor.width
            || height <= 0 || height > Math.ceil(dock.height)) {
            this.remove_strip();
            return;
        }

        this.strip ??= new DockStrip(dock, monitor, this.settings);
        this.strip.set_geometry(monitor, top, height);
    }

    remove_strip() {
        this.strip?.destroy();
        this.strip = null;
    }

    destroy_dash() {
        this.remove_strip();
        this.clear_pending_update();
        if (!this.background_group)
            return;

        this.connections.disconnect_all_for(this.background_group);
        this.restore_parent_caching();
        if (this.pipeline) {
            this.pipeline.destroy();
            this.bg_manager.destroy();
        }
        this.background_group.destroy();

        this.background = null;
        this.background_group = null;
        this.bg_manager = null;
        this.pipeline = null;
        this.corner_settings = null;
    }

    change_blur_type() {
        this.destroy_dash();

        const target = resolve_dock_target(this.dash_container);
        if (!target)
            return;

        const blur = this.dash_blur.add_blur(this.dash_container, target);
        if (!blur)
            return;

        target.content_parent.insert_child_below(blur.background_group, target.sibling ?? this.dash);
        this.set_blur(blur);

        if (this.settings.dash_to_dock.UNBLUR_IN_OVERVIEW && Main.overview.visible)
            this.background_group.hide();

        this.schedule_update();
    }

    update_pipeline() {
        if (!this.background)
            return;

        if (this.pipeline) {
            this.pipeline.change_pipeline_to(get_pipeline_id(this.settings.dash_to_dock));
        } else {
            const { pipelineId, tint } = static_dock_pipeline(this.settings);
            this.background.setPipeline(pipelineId, tint);
        }
    }

    update_corner_radius() {
        const { radius, corners } = get_dock_corners(this.dash_background);
        if (radius === this.corner_settings.radius && corners === this.corner_settings.corners)
            return;

        Object.assign(this.corner_settings, { radius, corners });
        if (this.pipeline)
            this.pipeline.set_corner_radius(radius);
        else
            this.background.updateCorners();
    }

    update_visibility() {
        if (!this.background_group)
            return;

        let opacity = 255;
        let visible = true;
        let ancestor = this.dash;
        const parent = this.background_group.get_parent();
        while (ancestor && ancestor !== parent) {
            opacity = Math.round(opacity * ancestor.opacity / 255);
            visible &&= ancestor.visible;
            ancestor = ancestor.get_parent();
        }
        this.background_group.opacity = opacity;
        this.background_group.visible = visible
            && !(this.settings.dash_to_dock.UNBLUR_IN_OVERVIEW && Main.overview.visible);
    }

    update_size() {
        if (!this.background_group)
            return;

        this.update_visibility();

        // The container can need layout while its background is still allocated. Complete
        // that layout too: unchanged boxes may not emit another allocation signal.
        this.dash_container.get_allocation_box();
        this.dash_background.get_allocation_box();
        if (!has_valid_allocation(this.dash_container) ||
            !has_valid_allocation(this.dash) ||
            !has_valid_allocation(this.dash_background))
            return;

        if (this.dash_blur.is_static) {
            let monitor = Main.layoutManager.findMonitorForActor(this.dash_container);
            if (!monitor) return;

            if (this.current_monitor_index !== monitor.index) {
                this.current_monitor_index = monitor.index;
                this.change_blur_type();
                // no return here, so we can position and clip the replacement before the next paint
            }

            // same as the dynamic blur: a hidden group has no allocation, so its position isn't a
            // number yet, and Clutter would never allocate a blur moved to a NaN position
            let dash_box = this.get_dash_position(monitor);
            if (!dash_box || !Object.values(dash_box).every(Number.isFinite))
                return;

            const clip_x = Math.floor(dash_box.clip_x);
            const clip_y = Math.floor(dash_box.clip_y);
            const clip_w = Math.ceil(dash_box.clip_width);
            const clip_h = Math.ceil(dash_box.clip_height);

            this.background.set_pivot_point(0, 0);
            this.background.scale_x = 1 / dash_box.parent_scale_x;
            this.background.scale_y = 1 / dash_box.parent_scale_y;
            this.background.x = dash_box.background_x;
            this.background.y = dash_box.background_y;

            this.background.set_clip(clip_x, clip_y, clip_w, clip_h);
            this.update_strip(monitor);
        } else {
            // a hidden group has no allocation, so the geometry relative to it isn't a number yet:
            // Clutter can't allocate an actor at a NaN position, and wouldn't relayout it afterwards
            const geometry = this.get_dynamic_geometry();
            if (!Object.values(geometry).every(Number.isFinite))
                return;
            this.background.set_position(geometry.x, geometry.y);
            this.background.set_size(geometry.width, geometry.height);
        }
        this.update_corner_radius();
    }

    get_dash_position(monitor) {
        let parent = this.background_group.get_parent();

        let [group_stage_x, group_stage_y] = this.background_group.get_transformed_position();
        let [parent_stage_width, parent_stage_height] = parent.get_transformed_size();
        let [bg_stage_x, bg_stage_y] = this.dash_background.get_transformed_position();
        let [bg_stage_width, bg_stage_height] = this.dash_background.get_transformed_size();

        const parent_scale_x = parent.width > 0
            ? parent_stage_width / parent.width
            : 1;
        const parent_scale_y = parent.height > 0
            ? parent_stage_height / parent.height
            : 1;
        if (parent_scale_x <= 0 || parent_scale_y <= 0)
            return null;

        let background_x = (monitor.x - group_stage_x) / parent_scale_x;
        let background_y = (monitor.y - group_stage_y) / parent_scale_y;

        let clip_x = bg_stage_x - monitor.x;
        let clip_y = bg_stage_y - monitor.y;

        return {
            background_x,
            background_y,
            clip_x,
            clip_y,
            clip_width: bg_stage_width,
            clip_height: bg_stage_height,
            parent_scale_x,
            parent_scale_y,
        };
    }

    get_dynamic_geometry() {
        const parent = this.background_group.get_parent();
        const target = this.get_relative_geometry(this.dash_background, parent);
        const group = this.get_relative_geometry(this.background_group, parent);

        return {
            x: target.x - group.x,
            y: target.y - group.y,
            width: target.width,
            height: target.height,
        };
    }

    get_relative_geometry(actor, parent) {
        const { width, height } = actor;
        const corners = [
            [0, 0],
            [width, 0],
            [0, height],
            [width, height],
        ].map(([x, y]) => actor.apply_relative_transform_to_point(
            parent,
            new Graphene.Point3D({ x, y })
        ));
        const xs = corners.map(point => point.x);
        const ys = corners.map(point => point.y);
        const x1 = Math.min(...xs);
        const y1 = Math.min(...ys);
        return {
            x: x1,
            y: y1,
            width: Math.max(...xs) - x1,
            height: Math.max(...ys) - y1,
        };
    }
}
