import Cogl from 'gi://Cogl';

import { get_snippet } from '../shader/snippet_cache.js';
import {
    getTextureCapacity,
    largestViewSize,
    TEXTURE_REGION_SOURCE,
    TextureRegion,
    textureFits,
    textureRegionDeclarations,
} from '../shader/texture_region.js';

const SOURCE_REGION = 'bms_deformed_backdrop';

// Calculate the same vertices as Clutter, with the original positions as the destination and
// the deformed positions as the sample coordinates. Compiz will apply the forward mesh later.
export function getBackdropMesh(effect, offscreen, local, stage) {
    if (!(offscreen instanceof Cogl.Offscreen) || offscreen.get_texture() !== effect.get_texture())
        return null;

    const [columns, rows] = effect.get_n_tiles();
    const width = offscreen.get_width();
    const height = offscreen.get_height();
    const [[left, top], [right], [, bottom]] = local;
    if (left === right || top === bottom)
        return null;

    const [origin, topRight, bottomLeft] = stage;
    const project = (x, y) => [
        origin[0] + x * (topRight[0] - origin[0]) + y * (bottomLeft[0] - origin[0]),
        origin[1] + x * (topRight[1] - origin[1]) + y * (bottomLeft[1] - origin[1]),
    ];
    const points = [];
    const positions = [];
    const vertex = {x: 0, y: 0, tx: 0, ty: 0};
    for (let row = 0; row <= rows; row++) {
        for (let col = 0; col <= columns; col++) {
            vertex.tx = col / columns;
            vertex.ty = row / rows;
            vertex.x = width * vertex.tx;
            vertex.y = height * vertex.ty;
            const x = (vertex.x - left) / (right - left);
            const y = (vertex.y - top) / (bottom - top);
            effect.vfunc_deform_vertex(width, height, vertex);
            const sample = project((vertex.x - left) / (right - left),
                (vertex.y - top) / (bottom - top));
            points.push(sample);
            positions.push([x, y]);
        }
    }

    return {points, positions, columns, rows};
}

function createSource(context, width, height) {
    const texture = Cogl.Texture2D.new_with_size(context, width, height);
    texture.allocate();
    const framebuffer = Cogl.Offscreen.new_with_texture(texture);
    framebuffer.allocate();
    const pipeline = Cogl.Pipeline.new(context);
    pipeline.set_layer_texture(0, texture);
    pipeline.set_layer_filters(0, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
    pipeline.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
    const snippet = get_snippet(SOURCE_REGION, () => {
        const code = Cogl.Snippet.new(Cogl.SnippetHook.TEXTURE_LOOKUP,
            `${textureRegionDeclarations(SOURCE_REGION)}\n${TEXTURE_REGION_SOURCE}`, null);
        code.set_replace(`
            vec2 uv = cogl_tex_coord.st;
            if (any(lessThan(uv, vec2(0.0))) || any(greaterThanEqual(uv, ${SOURCE_REGION}.xy)))
                cogl_texel = vec4(0.0);
            else
                cogl_texel = bms_sample_region(cogl_sampler, uv, ${SOURCE_REGION});
        `);
        return code;
    });
    pipeline.add_layer_snippet(0, snippet);
    return {framebuffer, pipeline, width, height, region: new TextureRegion(pipeline, SOURCE_REGION)};
}

export function ensureBackdropMeshSource(target, bounds) {
    const {copyWidth: width, copyHeight: height, sourceX: x, sourceY: y} = bounds;
    let source = target.meshSource;
    if (!source || !textureFits(source, width, height, source.width, source.height)) {
        const limit = largestViewSize();
        source = createSource(target.context,
            getTextureCapacity(width, source?.width ?? width, limit.width),
            getTextureCapacity(height, source?.height ?? height, limit.height));
        target.meshSource = source;
    }
    if (source.x !== x || source.y !== y || source.usedWidth !== width || source.usedHeight !== height) {
        source.framebuffer.clear4f(Cogl.BufferBit.COLOR, 0, 0, 0, 0);
        Object.assign(source, {x, y, usedWidth: width, usedHeight: height});
        source.region.update(source);
        source.needsFullCapture = true;
    }
    return source;
}

function createPrimitive(context, columns, rows) {
    const stride = columns + 1;
    const indices = [0, stride];

    // match Clutter's triangle strip, including its alternating diagonals
    for (let row = 0; row < rows; row++) {
        const backwards = row % 2 !== 0;
        for (let col = 1; col <= columns; col++) {
            const x = backwards ? columns - col : col;
            indices.push(row * stride + x, (row + 1) * stride + x);
        }
        if (row + 1 < rows) {
            const edge = backwards ? 0 : columns;
            const last = (row + 1) * stride + edge;
            indices.push(last, last, last + stride);
        }
    }

    const vertices = new Float32Array(indices.length * 4);
    const data = new Uint8Array(vertices.buffer);
    const buffer = Cogl.AttributeBuffer.new(context, data);
    buffer.set_update_hint(Cogl.BufferUpdateHint.DYNAMIC);
    const attributes = [
        Cogl.Attribute.new(buffer, 'cogl_position_in', 16, 0, 2, Cogl.AttributeType.FLOAT),
        Cogl.Attribute.new(buffer, 'cogl_tex_coord0_in', 16, 8, 2, Cogl.AttributeType.FLOAT),
    ];
    const primitive = Cogl.Primitive.new_with_attributes(Cogl.VerticesMode.TRIANGLE_STRIP,
        indices.length, attributes);
    return {buffer, columns, data, indices, primitive, rows, vertices};
}

export function drawBackdropMesh(target, source, {points, positions, rows, columns}) {
    if (target.mesh?.rows !== rows || target.mesh.columns !== columns)
        target.mesh = createPrimitive(target.context, columns, rows);

    const {buffer, data, indices, primitive, vertices} = target.mesh;
    for (let i = 0; i < indices.length; i++) {
        const index = indices[i];
        const [x, y] = positions[index];
        const [sampleX, sampleY] = points[index];
        vertices[4 * i] = x;
        vertices[4 * i + 1] = y;
        vertices[4 * i + 2] = (sampleX - source.x) / source.width;
        vertices[4 * i + 3] = (sampleY - source.y) / source.height;
    }

    buffer.set_data(0, data, data.byteLength);
    const framebuffer = target.framebuffer;
    framebuffer.set_viewport(0, 0, target.usedWidth, target.usedHeight);
    framebuffer.orthographic(0, 0, 1, 1, -1, 1);
    framebuffer.clear4f(Cogl.BufferBit.COLOR, 0, 0, 0, 0);
    primitive.draw(framebuffer, source.pipeline);
}
