import { get_pipeline_id } from '../../../conveniences/style.js';
import { DEFAULT_PARAMS as REFRACTION_DEFAULTS } from '../../../effects/refraction/refraction_config.js';
import { getRoundedCorners } from '../../../render/corner_policy.js';
import { has_style_class } from '../actors.js';

const BORDERLESS_STYLE_CLASS = 'bms-popup-borderless';
const LIQUID_GLASS_STYLE_CLASS = 'bms-popup-liquid-glass';
const SCREENSHOT_SCRIM_STYLE_CLASS = 'bms-screenshot-panel-scrim';
const BLUR_EFFECT_TYPES = new Set([
    'dual_kawase_blur',
    'gaussian_blur',
    'native_static_gaussian_blur',
    'native_dynamic_gaussian_blur',
]);

function pipeline_has_tint(pipeline) {
    return (pipeline?.effects ?? []).some(effect => {
        const params = effect.params ?? {};
        if (effect.type === 'color') {
            const color = params.color;
            return !color || color[3] > 0.01;
        }
        if (effect.type === 'refraction')
            return (params.tint ?? REFRACTION_DEFAULTS.tint) > 0.01;
        if (effect.type === 'adaptive_brightness')
            return true;
        if (effect.type === 'luminosity')
            return (params.brightness_multiplicator ?? 1) < 0.99
                || (params.brightness_shift ?? 0) < -0.01;
        if (BLUR_EFFECT_TYPES.has(effect.type))
            return (params.brightness ?? 1) < 0.99;
        return false;
    });
}

function append_style(style, declaration) {
    const base = style ?? '';
    const separator = base.trim() && !base.trimEnd().endsWith(';') ? '; ' : '';
    return base + separator + declaration;
}

export const PopupBlurSurfaceStyle = class PopupBlurSurfaceStyle {
    constructor(surface) {
        this.surface = surface;
        this.style_before_radius = null;
        this.radius_style = null;
        this.liquid_glass = false;
        this.screenshot_scrim = false;
    }

    update_target_style() {
        const { target, settings } = this.surface;
        this.update_liquid_glass_style();
        this.update_border();

        if (!settings.popup.OVERRIDE_BACKGROUND
            || has_style_class(target, 'bms-keyboard-surface')
            || this.surface.uses_themed_radius()) {
            this.restore_radius_style();
            return;
        }

        this.style_before_radius = this.get_style_without_radius(target.get_style());
        const corners = getRoundedCorners(settings.popup.ROUNDED_CORNERS);
        const radius = this.surface.get_corner_radius();
        const top = corners.corners_top ? radius : 0;
        const bottom = corners.corners_bottom ? radius : 0;

        // Mark our declaration so it can be removed even if another extension edits the style.
        this.radius_style = `border-radius: ${top}px ${top}px ${bottom}px ${bottom}px /* bms-popup-corners */;`;
        target.set_style(append_style(this.style_before_radius, this.radius_style));
    }

    restore_target_style() {
        this.surface.target.remove_style_class_name(BORDERLESS_STYLE_CLASS);
        this.set_liquid_glass(false);
        this.set_screenshot_scrim(false);
        this.restore_radius_style();
    }

    get_style_without_radius(style) {
        if (this.radius_style === null || style === null)
            return style;
        if (style === append_style(this.style_before_radius, this.radius_style))
            return this.style_before_radius;
        return style.replace(this.radius_style, '');
    }

    restore_radius_style() {
        if (this.radius_style === null)
            return;

        const target = this.surface.target;
        const current_style = target.get_style();
        const restored_style = this.get_style_without_radius(current_style);
        this.forget_radius_style();
        if (restored_style !== current_style)
            target.set_style(restored_style);
    }

    forget_target_style() {
        this.liquid_glass = false;
        this.screenshot_scrim = false;
        this.forget_radius_style();
    }

    forget_radius_style() {
        this.style_before_radius = null;
        this.radius_style = null;
    }

    update_border() {
        const { target, settings } = this.surface;
        if (settings.popup.OVERRIDE_BACKGROUND && !settings.popup.SHOW_BORDER)
            target.add_style_class_name(BORDERLESS_STYLE_CLASS);
        else
            target.remove_style_class_name(BORDERLESS_STYLE_CLASS);
    }

    update_liquid_glass_style() {
        const { settings } = this.surface;
        const pipeline = global.blur_my_shell._pipelines_manager.get_pipeline(
            get_pipeline_id(settings.popup)
        );
        const has_refraction = pipeline.effects.some(effect => effect.type === 'refraction');
        this.set_liquid_glass(settings.popup.OVERRIDE_BACKGROUND && has_refraction);
        this.set_screenshot_scrim(
            settings.popup.OVERRIDE_BACKGROUND
            && has_style_class(this.surface.target, 'screenshot-ui-panel')
            && !pipeline_has_tint(pipeline)
        );
    }

    set_liquid_glass(enabled) {
        if (this.liquid_glass === enabled)
            return;

        this.liquid_glass = enabled;
        if (enabled)
            this.surface.target.add_style_class_name(LIQUID_GLASS_STYLE_CLASS);
        else
            this.surface.target.remove_style_class_name(LIQUID_GLASS_STYLE_CLASS);
    }

    set_screenshot_scrim(enabled) {
        if (this.screenshot_scrim === enabled)
            return;

        this.screenshot_scrim = enabled;
        if (enabled)
            this.surface.target.add_style_class_name(SCREENSHOT_SCRIM_STYLE_CLASS);
        else
            this.surface.target.remove_style_class_name(SCREENSHOT_SCRIM_STYLE_CLASS);
    }
};
