import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import * as utils from '../../conveniences/utils.js';
import * as uniforms from '../../render/shader/uniforms.js';
import { get_snippet } from '../../render/shader/snippet_cache.js';
import {
    SURFACE_SAMPLING_SOURCE,
    SURFACE_TEXTURE_REGION,
    TextureRegion,
} from '../../render/shader/texture_region.js';
import { addPassNode } from '../blur/kawase_passes.js';

const Shell = await utils.import_in_shell_only('gi://Shell');
const Cogl = await utils.import_in_shell_only('gi://Cogl');
const Graphene = await utils.import_in_shell_only('gi://Graphene');

const SHADER_FILENAME = 'color.glsl';
const SHADER_SOURCE = utils.get_shader_source(Shell, SHADER_FILENAME, import.meta.url);
const BRIGHTNESS_INTERVAL_US = 1000000 / 15;
const BRIGHTNESS_SNIPPET_KEY = 'color-adaptive-brightness';
const BRIGHTNESS_SHADER_SOURCE = `${SURFACE_SAMPLING_SOURCE}
uniform sampler2D tex;

float bms_brightness_luminance(vec3 color) {
    return dot(color, vec3(0.2126, 0.7152, 0.0722));
}

void bms_brightness() {
    float sum = 0.0;
    for (int y = 0; y < 3; y++) {
        for (int x = 0; x < 3; x++) {
            vec2 uv = (vec2(float(x), float(y)) + 0.5) / 3.0;
            vec4 s = bms_texture2D(tex, uv);
            sum += s.a > 0.0 ? bms_brightness_luminance(s.rgb / s.a) : 0.0;
        }
    }
    cogl_color_out = vec4(vec3(sum / 9.0), 1.0);
}
`;

function create_brightness_snippet() {
    const snippet = Cogl.Snippet.new(
        Cogl.SnippetHook.FRAGMENT,
        BRIGHTNESS_SHADER_SOURCE,
        null
    );
    snippet.set_replace('bms_brightness();');
    return snippet;
}

const DEFAULT_PARAMS = {
    color: [0.0, 0.0, 0.0, 0.0],
    blend_mode: 0,
    opacity_factor: 1,
    adaptive_darkening: false,
    adaptive_darkening_strength: 0.5
};
const FUSED_PASS = utils.IS_IN_PREFERENCES ? null : {
    functions: utils.get_shader_functions(SHADER_SOURCE),
    uniforms: [
        'red', 'green', 'blue', 'blend', 'mode', 'opacity_factor',
        'adaptive_darkening', 'adaptive_darkening_strength',
    ],
    samplers: ['brightness_tex'],
    call: prefix => `bms_color_darken(color, vec3(${prefix}red, ${prefix}green, ${prefix}blue), `
        + `${prefix}blend * ${prefix}opacity_factor, ${prefix}mode, `
        + `${prefix}brightness_tex, ${prefix}adaptive_darkening, `
        + `${prefix}adaptive_darkening_strength)`,
};


const COLOR_EFFECT_META = {
        GTypeName: "ColorEffect",
        Properties: {
            'red': GObject.ParamSpec.double(
                `red`,
                `Red`,
                `Red value in shader`,
                GObject.ParamFlags.READWRITE,
                0.0, 1.0,
                0.0,
            ),
            'green': GObject.ParamSpec.double(
                `green`,
                `Green`,
                `Green value in shader`,
                GObject.ParamFlags.READWRITE,
                0.0, 1.0,
                0.0,
            ),
            'blue': GObject.ParamSpec.double(
                `blue`,
                `Blue`,
                `Blue value in shader`,
                GObject.ParamFlags.READWRITE,
                0.0, 1.0,
                0.0,
            ),
            'blend': GObject.ParamSpec.double(
                `blend`,
                `Blend`,
                `Amount of blending between the colors`,
                GObject.ParamFlags.READWRITE,
                0.0, 1.0,
                0.0,
            ),
            'blend_mode': GObject.ParamSpec.int(
                `blend_mode`,
                `Blend mode`,
                `Blend mode`,
                GObject.ParamFlags.READWRITE,
                0, 17,
                0,
            ),
            'opacity_factor': GObject.ParamSpec.double(
                `opacity_factor`,
                `Opacity factor`,
                `Opacity factor`,
                GObject.ParamFlags.READWRITE,
                0.0, 1.0,
                1.0,
            ),
            'adaptive_darkening': GObject.ParamSpec.boolean(
                `adaptive_darkening`,
                `Adaptive darkening`,
                `Darken the whole surface by the brightness of the surface below`,
                GObject.ParamFlags.READWRITE,
                false,
            ),
            'adaptive_darkening_strength': GObject.ParamSpec.double(
                `adaptive_darkening_strength`,
                `Darkening strength`,
                `How much the surface darkens when the backdrop is fully bright`,
                GObject.ParamFlags.READWRITE,
                0.0, 1.0,
                0.5,
            )
        }
};

const ColorEffectClass = utils.IS_IN_PREFERENCES ? null : class ColorEffect extends utils.ShaderEffect {

        constructor(params) {
            super();

            utils.initialize_shader_effect(this, SHADER_SOURCE);

            this._red = null;
            this._green = null;
            this._blue = null;
            this._blend = null;
            this._blend_mode = null;
            this._opacity_factor = null;
            this._adaptive_darkening = null;
            this._adaptive_darkening_strength = null;
            this._brightness_target = null;
            this._last_brightness_update = 0;
            this._brightness_timeout_id = 0;
            this._fused_blur = null;

            this.color = params.color;
            this.blend_mode = params.blend_mode;
            this.opacity_factor = params.opacity_factor;
            this.adaptive_darkening = params.adaptive_darkening;
            this.adaptive_darkening_strength = params.adaptive_darkening_strength;
        }

        static get default_params() {
            return DEFAULT_PARAMS;
        }

        static get fused_pass() {
            return FUSED_PASS;
        }

        setFusedInto(blur) {
            super.setFusedInto(blur);
            this._fused_blur = blur;
        }

        get_fused_texture(name) {
            if (name !== 'brightness_tex')
                return null;
            return this._brightness_target ? this._brightness_target.texture : null;
        }

        get red() {
            return this._red;
        }

        set red(value) {
            const red = utils.clamp(value, 0, 1, DEFAULT_PARAMS.color[0]);
            if (this._red !== red) {
                this._red = red;

                uniforms.set_uniform(this, 'red', parseFloat(this._red - 1e-6));
            }
        }

        get green() {
            return this._green;
        }

        set green(value) {
            const green = utils.clamp(value, 0, 1, DEFAULT_PARAMS.color[1]);
            if (this._green !== green) {
                this._green = green;

                uniforms.set_uniform(this, 'green', parseFloat(this._green - 1e-6));
            }
        }

        get blue() {
            return this._blue;
        }

        set blue(value) {
            const blue = utils.clamp(value, 0, 1, DEFAULT_PARAMS.color[2]);
            if (this._blue !== blue) {
                this._blue = blue;

                uniforms.set_uniform(this, 'blue', parseFloat(this._blue - 1e-6));
            }
        }

        get blend() {
            return this._blend;
        }

        set blend(value) {
            const blend = utils.clamp(value, 0, 1, DEFAULT_PARAMS.color[3]);
            if (this._blend !== blend) {
                this._blend = blend;

                uniforms.set_uniform(this, 'blend', parseFloat(this._blend - 1e-6));
                this._update_enabled();
            }
        }

        get blend_mode() {
            return this._blend_mode;
        }

        set blend_mode(value) {
            const blendMode = utils.clamp_integer(value, 0, 17, DEFAULT_PARAMS.blend_mode);
            if (this._blend_mode !== blendMode) {
                this._blend_mode = blendMode;

                uniforms.set_uniform(this, 'mode', this._blend_mode);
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
            }
        }

        get adaptive_darkening() {
            return this._adaptive_darkening;
        }

        set adaptive_darkening(value) {
            const adaptive_darkening = Boolean(value);
            if (this._adaptive_darkening !== adaptive_darkening) {
                this._adaptive_darkening = adaptive_darkening;

                uniforms.set_uniform(this, 'adaptive_darkening', adaptive_darkening ? 1 : 0);
                this._update_enabled();
            }
        }

        get adaptive_darkening_strength() {
            return this._adaptive_darkening_strength;
        }

        set adaptive_darkening_strength(value) {
            const strength = utils.clamp(
                value, 0, 1, DEFAULT_PARAMS.adaptive_darkening_strength
            );
            if (this._adaptive_darkening_strength !== strength) {
                this._adaptive_darkening_strength = strength;

                uniforms.set_uniform(this, 'adaptive_darkening_strength', parseFloat(strength));
                this._update_enabled();
            }
        }

        _update_enabled() {
            this.set_enabled(this.blend > 0
                || (this.adaptive_darkening && this.adaptive_darkening_strength > 0));
        }

        createTarget(context, textureWidth, textureHeight) {
            super.createTarget(context, textureWidth, textureHeight);

            this._brightness_target = null;
            this._ensure_brightness_target(context);
            this._apply_brightness_texture();
        }

        _create_brightness_target(context) {
            const texture = Cogl.Texture2D.new_with_size(context, 1, 1);
            texture.set_components(Cogl.TextureComponents.RGBA);
            texture.allocate();

            const framebuffer = Cogl.Offscreen.new_with_texture(texture);
            framebuffer.allocate();
            framebuffer.set_viewport(0, 0, 1, 1);
            framebuffer.set_modelview_matrix(new Graphene.Matrix().init_identity());
            framebuffer.orthographic(0, 0, 1, 1, -1, 1);

            const layer_pipeline = Cogl.Pipeline.new(context);
            layer_pipeline.set_layer_texture(0, texture);

            return { texture, framebuffer, layerPipeline: layer_pipeline };
        }

        _ensure_brightness_target(context) {
            if (this._brightness_target && this._brightness_target.context === context)
                return;

            const target = this._create_brightness_target(context);
            const pipeline = Cogl.Pipeline.new(context);
            pipeline.set_layer_texture(0, target.texture);
            pipeline.set_layer_filters(0, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
            pipeline.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
            pipeline.add_snippet(get_snippet(BRIGHTNESS_SNIPPET_KEY, create_brightness_snippet));

            this._brightness_target = {
                context,
                ...target,
                pipeline,
                region: new TextureRegion(pipeline, SURFACE_TEXTURE_REGION),
            };
        }

        _apply_brightness_texture() {
            if (!this.target || !this._brightness_target)
                return;

            const pipeline = this.target.pipeline;
            pipeline.set_layer_texture(1, this._brightness_target.texture);
            pipeline.set_layer_filters(1, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
            pipeline.set_layer_wrap_mode(1, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
            pipeline.set_uniform_1i(pipeline.get_uniform_location('brightness_tex'), 1);
        }

        _draw_brightness(source) {
            const context = source.context ?? source.framebuffer.get_context();
            this._ensure_brightness_target(context);
            const brightness = this._brightness_target;
            brightness.pipeline.set_layer_texture(0, source.texture);
            brightness.region.update(source);
            brightness.framebuffer.clear4f(Cogl.BufferBit.COLOR, 0, 0, 0, 0);
            brightness.framebuffer.draw_rectangle(brightness.pipeline, 0, 0, 1, 1);
        }

        _update_brightness() {
            if (this.target && this._can_update_brightness()) {
                this._draw_brightness(this.target);
                this._apply_brightness_texture();
            }
        }

        add_fused_pass_nodes(node, _bounds, blur) {
            const source = blur.inputTarget ?? blur.downTargets[0];
            if (!source || !this._can_update_brightness())
                return;
            const context = source.context ?? source.framebuffer.get_context();
            this._ensure_brightness_target(context);
            const brightness = this._brightness_target;
            brightness.pipeline.set_layer_texture(0, source.texture);
            brightness.region.update(source);
            addPassNode(node, brightness, brightness.pipeline,
                { x: 0, y: 0, width: 1, height: 1 }, 'Bms adaptive brightness');
        }

        _can_update_brightness() {
            if (!this.adaptive_darkening || this.adaptive_darkening_strength <= 0)
                return false;

            const now = GLib.get_monotonic_time();
            if (now - this._last_brightness_update < BRIGHTNESS_INTERVAL_US) {
                this._queue_brightness_repaint(now);
                return false;
            }
            this._last_brightness_update = now;
            return true;
        }

        _queue_brightness_repaint(now) {
            if (this._brightness_timeout_id)
                return;
            const delay = Math.ceil(
                (BRIGHTNESS_INTERVAL_US - (now - this._last_brightness_update)) / 1000
            );
            this._brightness_timeout_id = GLib.timeout_add(
                GLib.PRIORITY_DEFAULT, delay, () => {
                    this._brightness_timeout_id = 0;
                    this.queue_repaint();
                    return GLib.SOURCE_REMOVE;
                }
            );
        }

        releaseTargets() {
            if (this._brightness_timeout_id) {
                GLib.source_remove(this._brightness_timeout_id);
                this._brightness_timeout_id = 0;
            }
            this._brightness_target = null;
            super.releaseTargets();
        }

        set color(rgba) {
            const [r, g, b, a] = Array.isArray(rgba) ? rgba : DEFAULT_PARAMS.color;
            this.red = r;
            this.green = g;
            this.blue = b;
            this.blend = a;
        }

        get color() {
            return [this.red, this.green, this.blue, this.blend];
        }

        vfunc_paint_target(paint_node, paint_context) {
            if (this.adaptive_darkening && this.adaptive_darkening_strength > 0)
                this._update_brightness();
            uniforms.upload_uniforms(this);
            super.vfunc_paint_target(paint_node, paint_context);
        }
};

export const ColorEffect = utils.IS_IN_PREFERENCES
    ? { default_params: DEFAULT_PARAMS }
    : GObject.registerClass(COLOR_EFFECT_META, ColorEffectClass);
