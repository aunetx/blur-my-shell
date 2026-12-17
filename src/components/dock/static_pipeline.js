import { get_pipeline_id } from '../../conveniences/style.js';
import { sameEffect } from '../../render/static_blur/static_blur.js';

function normal_tint(effect) {
    if (effect.type !== 'color')
        return null;

    const { color, blend_mode = 0, opacity_factor = 1 } = effect.params;
    if (blend_mode !== 0 || !Array.isArray(color) || color.length !== 4)
        return null;

    const [red, green, blue, alpha] = color;
    return [red, green, blue, alpha * opacity_factor];
}

function additional_tint(dock, base, effect_classes) {
    if (dock.effects.length !== 2 || dock.effects[0].type !== 'dual_kawase_blur')
        return null;

    const tint = normal_tint(dock.effects[1]);
    if (!tint || base.effects.length < 1 || base.effects.length > 2)
        return null;

    if (!sameEffect(dock.effects[0], base.effects[0], effect_classes))
        return null;
    if (base.effects.length === 1)
        return tint;

    const existing = normal_tint(base.effects[1]);
    if (!existing || existing[3] > tint[3] || existing[3] === 1)
        return null;

    const [red, green, blue, alpha] = tint;
    if (red !== existing[0] || green !== existing[1] || blue !== existing[2])
        return null;

    return [red, green, blue, (alpha - existing[3]) / (1 - existing[3])];
}

export function static_dock_pipeline(settings) {
    const pipelines = global.blur_my_shell._pipelines_manager;
    const pipelineId = get_pipeline_id(settings.dash_to_dock);
    const sources = [];
    if (settings.panel.BLUR && settings.panel.STATIC_BLUR)
        sources.push(get_pipeline_id(settings.panel));
    if (settings.overview.BLUR)
        sources.push(get_pipeline_id(settings.overview));

    if (sources.includes(pipelineId))
        return { pipelineId };

    const dock = pipelines.get_pipeline(pipelineId);
    const effect_classes = global.blur_my_shell._effects_manager.PIPELINE_EFFECTS;
    for (const id of sources) {
        const tint = additional_tint(dock, pipelines.get_pipeline(id), effect_classes);
        if (tint)
            return { pipelineId: id, tint };
    }

    return { pipelineId };
}
