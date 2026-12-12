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

const Shell = await utils.import_in_shell_only('gi://Shell');
const Cogl = await utils.import_in_shell_only('gi://Cogl');
const Graphene = await utils.import_in_shell_only('gi://Graphene');

const SHADER_FILENAME = 'adaptive_brightness.glsl';
const SHADER_SOURCE = utils.get_shader_source(Shell, SHADER_FILENAME, import.meta.url);
const BRIGHTNESS_INTERVAL_US = 1000000 / 10;
const BRIGHTNESS_SNIPPET_KEY = 'adaptive-brightness-average';
const BRIGHTNESS_SHADER_SOURCE = `${SURFACE_SAMPLING_SOURCE}
uniform sampler2D tex;

float bms_adaptive_luminance(vec3 color) {
    return dot(color, vec3(0.2126, 0.7152, 0.0722));
}

void bms_adaptive_brightness() {
    float sum = 0.0;
    for (int y = 0; y < 3; y++) {
        for (int x = 0; x < 3; x++) {
            vec2 uv = (vec2(float(x), float(y)) + 0.5) / 3.0;
            vec4 s = bms_texture2D(tex, uv);
            sum += s.a > 0.0 ? bms_adaptive_luminance(s.rgb / s.a) : 0.0;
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
    snippet.set_replace('bms_adaptive_brightness();');
    return snippet;
}

const AUTO_PER_PIXEL_AREA = 200000;
const DEFAULT_PARAMS = {
    auto: true, mode: 0, min_brightness: 0.0, max_brightness: 1.0, opacity_factor: 1.0
};


const ADAPTIVE_BRIGHTNESS_EFFECT_META = {
        GTypeName: "AdaptiveBrightnessEffect",
        Properties: {
            'auto': GObject.ParamSpec.boolean(
                `auto`,
                `Automatic`,
                `Pick the mode from the surface size`,
                GObject.ParamFlags.READWRITE,
                true,
            ),
            'mode': GObject.ParamSpec.int(
                `mode`,
                `Mode`,
                `Whether to adjust the whole surface or each pixel`,
                GObject.ParamFlags.READWRITE,
                0, 1,
                0,
            ),
            'min_brightness': GObject.ParamSpec.double(
                `min_brightness`,
                `Minimum brightness`,
                `The darkest the surface average is allowed to be`,
                GObject.ParamFlags.READWRITE,
                0.0, 1.0,
                0.0,
            ),
            'max_brightness': GObject.ParamSpec.double(
                `max_brightness`,
                `Maximum brightness`,
                `The brightest the surface average is allowed to be`,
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

            this._brightness_target = null;
            this._last_brightness_update = 0;
            this._brightness_timeout_id = 0;
            this._scheduled_repaint = false;

            utils.setup_params(this, params);
        }

        static get default_params() {
            return DEFAULT_PARAMS;
        }

        get auto() {
            return this._auto;
        }

        set auto(value) {
            const auto = Boolean(value);
            if (this._auto !== auto) {
                this._auto = auto;
                this.queue_repaint();
            }
        }

        get mode() {
            return this._mode;
        }

        set mode(value) {
            const mode = utils.clamp_integer(value, 0, 1, DEFAULT_PARAMS.mode);
            if (this._mode !== mode) {
                this._mode = mode;
                this.queue_repaint();
            }
        }

        _effective_mode() {
            if (!this.auto)
                return this.mode;
            if (!this.target)
                return 0;
            const area = this.target.logicalWidth * this.target.logicalHeight;
            return area > AUTO_PER_PIXEL_AREA ? 1 : 0;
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
            if (!this.enabled)
                this._cancel_brightness_repaint();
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

            return { texture, framebuffer };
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
            if (this._effective_mode() !== 0)
                return;
            if (this.target && this._can_update_brightness()) {
                this._draw_brightness(this.target);
                this._apply_brightness_texture();
            }
        }

        _can_update_brightness() {
            if (!this.enabled)
                return false;

            const now = GLib.get_monotonic_time();
            if (now - this._last_brightness_update < BRIGHTNESS_INTERVAL_US) {
                if (!this._scheduled_repaint)
                    this._queue_brightness_repaint(now);
                return false;
            }

            this._cancel_brightness_repaint();
            this._last_brightness_update = now;
            return true;
        }

        _queue_brightness_repaint(now) {
            if (this._brightness_timeout_id)
                return;
            const delay = Math.max(16, Math.ceil(
                (BRIGHTNESS_INTERVAL_US - (now - this._last_brightness_update)) / 1000
            ));
            this._brightness_timeout_id = GLib.timeout_add(
                GLib.PRIORITY_DEFAULT, delay, () => {
                    this._brightness_timeout_id = 0;
                    this._scheduled_repaint = true;
                    this.queue_repaint();
                    return GLib.SOURCE_REMOVE;
                }
            );
        }

        _cancel_brightness_repaint() {
            if (this._brightness_timeout_id) {
                GLib.source_remove(this._brightness_timeout_id);
                this._brightness_timeout_id = 0;
            }
            this._scheduled_repaint = false;
        }

        releaseTargets() {
            this._cancel_brightness_repaint();
            this._brightness_target = null;
            super.releaseTargets();
        }

        vfunc_paint_target(paint_node, paint_context) {
            if (this.target) {
                this.target.pipeline.set_uniform_1i(
                    this.target.pipeline.get_uniform_location('mode'),
                    this._effective_mode()
                );
            }
            this._update_brightness();
            uniforms.upload_uniforms(this);
            super.vfunc_paint_target(paint_node, paint_context);
        }
};

export const AdaptiveBrightnessEffect = utils.IS_IN_PREFERENCES
    ? { default_params: DEFAULT_PARAMS }
    : GObject.registerClass(ADAPTIVE_BRIGHTNESS_EFFECT_META, AdaptiveBrightnessEffectClass);