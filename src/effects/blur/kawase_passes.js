import * as utils from '../../conveniences/utils.js';
import { get_snippet } from '../../render/shader/snippet_cache.js';
import { addRectangle } from '../../render/paint_nodes.js';
import { ROUNDED_MASK_SOURCE } from '../../render/shader/rounded_mask.js';
import { TEXTURE_REGION_SOURCE, textureRegionDeclarations } from '../../render/shader/texture_region.js';

const Clutter = await utils.import_in_shell_only('gi://Clutter');
const Cogl = await utils.import_in_shell_only('gi://Cogl');

export const SOURCE_REGION = 'source_region';
export const ORIGINAL_REGION = 'original_region';

const SOURCE_SAMPLING_DECLARATIONS = `
${textureRegionDeclarations(SOURCE_REGION)}
${TEXTURE_REGION_SOURCE}
#define source_sample(uv) bms_sample_region(cogl_sampler0, uv, ${SOURCE_REGION})
`;

const ORIGINAL_SAMPLING_DECLARATIONS = `
${textureRegionDeclarations(ORIGINAL_REGION)}
#define original_sample() bms_sample_region(cogl_sampler1, cogl_tex_coord1_in.xy * ${ORIGINAL_REGION}.xy, ${ORIGINAL_REGION})
`;

export const DOWNSAMPLE_DECLARATIONS = `
uniform float halfpixel_x;
uniform float halfpixel_y;
#define halfpixel vec2(halfpixel_x, halfpixel_y)
${SOURCE_SAMPLING_DECLARATIONS}
`;

export const DOWNSAMPLE_CODE = `
vec2 uv = cogl_tex_coord_in[0].xy * ${SOURCE_REGION}.xy;
vec4 sum = source_sample(uv) * 4.0;
sum += source_sample(uv - halfpixel * 2.0);
sum += source_sample(uv + halfpixel * 2.0);
sum += source_sample(uv + vec2(halfpixel.x, -halfpixel.y) * 2.0);
sum += source_sample(uv - vec2(halfpixel.x, -halfpixel.y) * 2.0);
cogl_color_out = sum / 8.0;
`;

export const UPSAMPLE_DECLARATIONS = `
uniform float halfpixel_x;
uniform float halfpixel_y;
#define halfpixel vec2(halfpixel_x, halfpixel_y)
uniform float level_blend;
${SOURCE_SAMPLING_DECLARATIONS}
${ORIGINAL_SAMPLING_DECLARATIONS}
`;

const UPSAMPLE_BODY = `
vec2 uv = cogl_tex_coord_in[0].xy * ${SOURCE_REGION}.xy;
vec4 sum = source_sample(uv - halfpixel);
sum += source_sample(uv + halfpixel);
sum += source_sample(uv + vec2(halfpixel.x, -halfpixel.y));
sum += source_sample(uv - vec2(halfpixel.x, -halfpixel.y));
vec4 color = sum / 4.0;
`;

export const UPSAMPLE_CODE = `${UPSAMPLE_BODY}
if (level_blend < 1.0)
    color = mix(original_sample(), color, level_blend);
cogl_color_out = color;
`;

export const UPSAMPLE_OUTPUT_DECLARATIONS = `${UPSAMPLE_DECLARATIONS}
uniform float opacity_factor;
uniform float brightness;
uniform float output_width;
uniform float output_height;
${ROUNDED_MASK_SOURCE}

uniform float bms_resource_scale;
uniform float filter_origin_x;
uniform float filter_origin_y;

float dither(vec2 position) {
    vec3 hash = fract(floor(position.xyx) * 0.1031);
    hash += dot(hash, hash.yzx + 33.33);
    return fract((hash.x + hash.y) * hash.z) - 0.5;
}
`;

/// The last pass, with the effects drawn right after the blur, which are given the color so far and
/// the position in physical pixels as `color` and `pixel`.
export function upsampleOutputCode(fusedEffects, directBlend, opaque) {
    const sampling = directBlend ? `
vec2 coords = cogl_tex_coord_in[0].xy;
vec4 filteredColor = mix(bms_sample_region(cogl_sampler2, coords * previous_region.xy, previous_region),
    source_sample(coords * ${SOURCE_REGION}.xy), level_blend);
` : opaque ? `
vec4 filteredColor = source_sample(cogl_tex_coord_in[0].xy * ${SOURCE_REGION}.xy);
` : `
vec4 filteredColor = sourceColor;
if (level_blend > 0.0) {
    vec4 blurred = source_sample(cogl_tex_coord_in[0].xy * ${SOURCE_REGION}.xy);
    filteredColor = mix(sourceColor, blurred, level_blend);
}`;
    return `
${opaque ? '' : 'vec4 sourceColor = original_sample();'}
${sampling}
filteredColor.rgb *= brightness;
vec4 color = ${opaque ? 'filteredColor' : 'mix(sourceColor, filteredColor, opacity_factor)'} * cogl_color_in.a;
vec2 position = cogl_tex_coord_in[0].xy * vec2(output_width, output_height)
    + vec2(filter_origin_x, filter_origin_y);
vec2 pixel = position * bms_resource_scale;
${fusedEffects}
color.rgb += dither(pixel) * 2.0 / 255.0 * color.a;
if (corner_radius > 0.0)
    color *= corner_coverage(position);
cogl_color_out = color;
`;
}

function createSnippet(declarations, code) {
    return get_snippet(`${declarations}\n${code}`, () => {
        const snippet = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, declarations, null);
        snippet.set_replace(code);
        return snippet;
    });
}

export function levelSize(size, level) {
    return Math.max(1, Math.ceil(size / 2 ** level));
}

export function resizeRenderTarget(target, level, width, height) {
    target.usedWidth = levelSize(width, level);
    target.usedHeight = levelSize(height, level);
    target.framebuffer.set_viewport(0, 0, target.usedWidth, target.usedHeight);
}

export function projectRenderTarget(target, bounds) {
    target.framebuffer.orthographic(bounds.x, bounds.y,
        bounds.x + bounds.width, bounds.y + bounds.height, -1, 1);
}

export function createRenderTarget(context, width, height) {
    const texture = Cogl.Texture2D.new_with_size(context, width, height);
    texture.set_components(Cogl.TextureComponents.RGBA);
    texture.allocate();

    const framebuffer = Cogl.Offscreen.new_with_texture(texture);
    framebuffer.allocate();

    const layerPipeline = Cogl.Pipeline.new(context);
    layerPipeline.set_layer_texture(0, texture);

    return { texture, framebuffer, layerPipeline, width, height, usedWidth: 0, usedHeight: 0 };
}

export function createPassPipeline(context, texture, declarations, code) {
    const pipeline = Cogl.Pipeline.new(context);
    pipeline.set_layer_texture(0, texture);
    pipeline.set_layer_filters(0, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
    pipeline.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
    pipeline.add_snippet(createSnippet(declarations, code));
    return pipeline;
}

export function setFloat(pipeline, name, value) {
    pipeline.set_uniform_1f(pipeline.get_uniform_location(name), value);
}

export function setInt(pipeline, name, value) {
    pipeline.set_uniform_1i(pipeline.get_uniform_location(name), value);
}

// vec2 uniforms are split into two floats, as set_uniform_float() crashes on Mutter < 48.6/49.1
// (broken array introspection)
export function setVector2(pipeline, name, x, y) {
    setFloat(pipeline, `${name}_x`, x);
    setFloat(pipeline, `${name}_y`, y);
}

// Intermediate and cached pixels replace their destination, including alpha.
// Direct output uses Cogl's default premultiplied source-over blend.
export function setOverwrite(pipeline, overwrite) {
    pipeline.set_blend(overwrite ? 'RGBA = ADD(SRC_COLOR, 0)'
        : 'RGBA = ADD(SRC_COLOR, DST_COLOR*(1-SRC_COLOR[A]))');
}

// Unlike partial damage, a composed backdrop is painted later by Clutter.
// Apply the clip inside the layer, after it has bound its own framebuffer.
export function clipLayer(layer, clip) {
    if (!clip)
        return layer;
    const node = new Clutter.ClipNode();
    addRectangle(node, clip.x, clip.y, clip.width, clip.height);
    layer.add_child(node);
    return node;
}

export function addPassNode(parent, target, pipeline, bounds, name, rect = null, clip = null) {
    if (rect) {
        // A LayerNode clears its target. For a direct backdrop all inputs
        // are ready at paint time, so overwrite just the affected pixels.
        const { framebuffer, usedWidth, usedHeight } = target;
        const scaleX = bounds.width / usedWidth;
        const scaleY = bounds.height / usedHeight;
        framebuffer.push_rectangle_clip(
            bounds.x + rect.x * scaleX, bounds.y + rect.y * scaleY,
            bounds.x + (rect.x + rect.width) * scaleX, bounds.y + (rect.y + rect.height) * scaleY);
        try {
            framebuffer.draw_rectangle(pipeline, bounds.x, bounds.y,
                bounds.x + bounds.width, bounds.y + bounds.height);
        } finally {
            framebuffer.pop_clip();
        }
        return;
    }
    const layerNode = Clutter.LayerNode.new_to_framebuffer(
        target.framebuffer,
        target.layerPipeline
    );
    layerNode.set_name(name);
    parent.add_child(layerNode);

    const pipelineNode = new Clutter.PipelineNode(pipeline);
    pipelineNode.set_name(`${name} sample`);
    addRectangle(pipelineNode, bounds.x, bounds.y, bounds.width, bounds.height);
    clipLayer(layerNode, clip).add_child(pipelineNode);
}
