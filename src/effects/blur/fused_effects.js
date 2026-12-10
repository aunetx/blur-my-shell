import * as utils from '../../conveniences/utils.js';
import { set_pipeline_uniform, uniform_type } from '../../render/shader/uniforms.js';

const Cogl = await utils.import_in_shell_only('gi://Cogl');

/// The per-pixel effects drawn right after a blur, which its last pass draws as well so that they
/// don't need a texture and a full-size pass each. Every effect gets uniforms of its own, prefixed
/// with its place in the list.
export class FusedEffects {
    constructor(effects = []) {
        this.effects = effects;
        this.passes = effects.map(effect => effect.constructor.fused_pass);
        this.pipeline = null;
        this.applied = [];
    }

    get declarations() {
        const functions = [...new Set(this.passes.map(pass => pass.functions))];
        const uniforms = this.passes.flatMap((pass, index) => [
            `uniform float fused${index}_enabled;`,
            ...pass.uniforms.map(name => `uniform ${uniform_type(name)} fused${index}_${name};`),
            ...(pass.samplers ?? []).map(name => `uniform sampler2D fused${index}_${name};`),
        ]);
        return [...functions, ...uniforms].join('\n');
    }

    /// Binds the textures the fused passes sample, on the layers after the blur's own.
    bind_samplers(pipeline) {
        let layer = 2;
        this.passes.forEach((pass, index) => {
            (pass.samplers ?? []).forEach(name => {
                const texture = this.effects[index].get_fused_texture(name);
                if (!texture)
                    return;
                pipeline.set_layer_texture(layer, texture);
                pipeline.set_layer_filters(layer,
                    Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
                pipeline.set_layer_wrap_mode(layer, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
                pipeline.set_uniform_1i(
                    pipeline.get_uniform_location(`fused${index}_${name}`), layer
                );
                layer++;
            });
        });
    }

    get code() {
        return this.passes.map((pass, index) =>
            `if (fused${index}_enabled > 0.5)\n    color = ${pass.call(`fused${index}_`)};`
        ).join('\n');
    }

    /// Adds the texture passes the fused effects need, before the blur's output.
    add_pass_nodes(node, bounds, blur) {
        this.passes.forEach((pass, index) => {
            if ((pass.samplers ?? []).length > 0)
                this.effects[index].add_fused_pass_nodes(node, bounds, blur);
        });
    }

    /// Uploads the uniforms that changed since the last paint.
    upload(pipeline) {
        if (this.pipeline !== pipeline) {
            this.pipeline = pipeline;
            this.applied = this.effects.map(() => new Map());
        }

        this.effects.forEach((effect, index) => {
            const applied = this.applied[index];
            const set = (name, value) => {
                if (applied.get(name) === value)
                    return;
                set_pipeline_uniform(pipeline,
                    pipeline.get_uniform_location(`fused${index}_${name}`), name, value);
                applied.set(name, value);
            };
            set('enabled', effect.enabled ? 1 : 0);
            this.passes[index].uniforms.forEach(name => set(name, effect._bms_uniforms.get(name)));
        });
    }
}
