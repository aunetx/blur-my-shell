import GObject from 'gi://GObject';

import * as utils from '../../conveniences/utils.js';
import * as uniforms from '../../render/shader/uniforms.js';
const Shell = await utils.import_in_shell_only('gi://Shell');

const SHADER_FILENAME = 'adaptive_brightness.glsl';
const SHADER_SOURCE = utils.get_shader_source(Shell, SHADER_FILENAME, import.meta.url);
const DEFAULT_PARAMS = {
    min_brightness: 0.0, max_brightness: 1.0, opacity_factor: 1.0
};
const FUSED_PASS = utils.IS_IN_PREFERENCES ? null : {
    functions: utils.get_shader_functions(SHADER_SOURCE),
    uniforms: ['min_brightness', 'max_brightness', 'opacity_factor'],
    call: prefix => `bms_adaptive_brightness(color, ${prefix}min_brightness, `
        + `${prefix}max_brightness, ${prefix}opacity_factor)`,
};


const ADAPTIVE_BRIGHTNESS_EFFECT_META = {
        GTypeName: "AdaptiveBrightnessEffect",
        Properties: {
            'min_brightness': GObject.ParamSpec.double(
                `min_brightness`,
                `Minimum brightness`,
                `The darkest a pixel is allowed to be`,
                GObject.ParamFlags.READWRITE,
                0.0, 1.0,
                0.0,
            ),
            'max_brightness': GObject.ParamSpec.double(
                `max_brightness`,
                `Maximum brightness`,
                `The brightest a pixel is allowed to be`,
                GObject.ParamFlags.READWRITE,
                0.0, 1.0,
                1.0,
            ),
            'opacity_factor': GObject.ParamSpec.double(
                `opacity_factor`,
                `Opacity factor`,
                `Opacity factor`,
                GObject.ParamFlags.READWRITE,
                0.0, 1.0,
                1.0,
            ),
        }
};

const AdaptiveBrightnessEffectClass = utils.IS_IN_PREFERENCES ? null : class AdaptiveBrightnessEffect extends utils.ShaderEffect {

        constructor(params) {
            super();

            utils.initialize_shader_effect(this, SHADER_SOURCE);

            utils.setup_params(this, params);
        }

        static get default_params() {
            return DEFAULT_PARAMS;
        }

        static get fused_pass() {
            return FUSED_PASS;
        }

        get min_brightness() {
            return this._min_brightness;
        }

        set min_brightness(value) {
            const min = utils.clamp(value, 0, 1, DEFAULT_PARAMS.min_brightness);
            if (this._min_brightness !== min) {
                this._min_brightness = min;

                uniforms.set_uniform(this, 'min_brightness', parseFloat(this._min_brightness));
                this._update_enabled();
            }
        }

        get max_brightness() {
            return this._max_brightness;
        }

        set max_brightness(value) {
            const max = utils.clamp(value, 0, 1, DEFAULT_PARAMS.max_brightness);
            if (this._max_brightness !== max) {
                this._max_brightness = max;

                uniforms.set_uniform(this, 'max_brightness', parseFloat(this._max_brightness));
                this._update_enabled();
            }
        }

        get opacity_factor() {
            return this._opacity_factor;
        }

        set opacity_factor(value) {
            const opacityFactor = utils.clamp(value, 0, 1, DEFAULT_PARAMS.opacity_factor);
            if (this._opacity_factor !== opacityFactor) {
                this._opacity_factor = opacityFactor;

                uniforms.set_uniform(this, 'opacity_factor', parseFloat(this._opacity_factor));
                this._update_enabled();
            }
        }

        _update_enabled() {
            this.set_enabled(this.opacity_factor > 0
                && (this.min_brightness > 0 || this.max_brightness < 1));
        }

        vfunc_paint_target(paint_node, paint_context) {
            uniforms.upload_uniforms(this);
            super.vfunc_paint_target(paint_node, paint_context);
        }
};

export const AdaptiveBrightnessEffect = utils.IS_IN_PREFERENCES
    ? { default_params: DEFAULT_PARAMS }
    : GObject.registerClass(ADAPTIVE_BRIGHTNESS_EFFECT_META, AdaptiveBrightnessEffectClass);
