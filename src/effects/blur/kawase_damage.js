// Use a single conservative box so fragmented damage never multiplies
// the number of draws. Physical pixel coordinates are half-open.
export function localDamageBounds(rectangles, geometry) {
    const limit = geometry.width * geometry.height * 0.6;
    if (rectangles.length === 1) {
        const rect = rectangles[0];
        if (rect.width <= 0 || rect.height <= 0 || rect.width * rect.height >= limit)
            return null;
        return {
            x: rect.x - geometry.sourceX, y: rect.y - geometry.sourceY,
            width: rect.width, height: rect.height,
        };
    }
    let x = geometry.width;
    let y = geometry.height;
    let right = 0;
    let bottom = 0;
    for (const rect of rectangles) {
        if (rect.width <= 0 || rect.height <= 0)
            continue;
        const left = rect.x - geometry.sourceX;
        const top = rect.y - geometry.sourceY;
        x = Math.min(x, left);
        y = Math.min(y, top);
        right = Math.max(right, left + rect.width);
        bottom = Math.max(bottom, top + rect.height);
        // The box can only grow. Keep the original rectangles for blits.
        if ((right - x) * (bottom - y) >= limit)
            return null;
    }
    if (right <= x || bottom <= y)
        return null;
    return { x, y, width: right - x, height: bottom - y };
}

// Mutter expands a fractional clip to logical pixels. The capture then
// erodes its edges by ceil(scale) + 1 physical pixels. Allow one more
// pixel for the capture origin rounding down between logical pixels.
export function redrawClip(out, scale, width, height) {
    const pad = Number.isInteger(scale) ? 0 : Math.ceil(scale) + 2;
    const x = Math.max(0, Math.floor((out.x - pad) / scale));
    const y = Math.max(0, Math.floor((out.y - pad) / scale));
    const right = Math.min(Math.ceil(width), Math.ceil((out.x + out.width + pad) / scale));
    const bottom = Math.min(Math.ceil(height), Math.ceil((out.y + out.height + pad) / scale));
    return { x, y, width: right - x, height: bottom - y };
}

// The safety border can shrink, but the original filter footprint must
// still be covered. A fragmented response may contain holes.
export function coversFractionalHalo(rect, out, clip, scale) {
    return rect.x <= out.x && rect.y <= out.y
        && rect.x + rect.width >= out.x + out.width
        && rect.y + rect.height >= out.y + out.height
        && rect.x >= Math.floor(clip.x * scale)
        && rect.y >= Math.floor(clip.y * scale)
        && rect.x + rect.width <= Math.ceil((clip.x + clip.width) * scale) + 1
        && rect.y + rect.height <= Math.ceil((clip.y + clip.height) * scale) + 1;
}

// Each filtered tap can also read the adjacent texel. Round outwards
// at each step, using actual level sizes (including odd dimensions).
function project(rect, fromWidth, fromHeight, width, height, reach) {
    const x = Math.max(0, Math.floor((rect.x - reach) * width / fromWidth));
    const y = Math.max(0, Math.floor((rect.y - reach) * height / fromHeight));
    const right = Math.min(width, Math.ceil((rect.x + rect.width + reach) * width / fromWidth));
    const bottom = Math.min(height, Math.ceil((rect.y + rect.height + reach) * height / fromHeight));
    return { x, y, width: right - x, height: bottom - y };
}

export function kawaseDamage(rect, width, height, passes, outputLevel) {
    const down = [];
    const up = [];
    let w = width;
    let h = height;
    for (let i = 1; i <= passes; i++) {
        const nextW = Math.ceil(w / 2);
        const nextH = Math.ceil(h / 2);
        rect = project(rect, w, h, nextW, nextH, 1.5);
        down[i] = rect;
        w = nextW;
        h = nextH;
    }
    for (let i = passes - 1; i >= outputLevel; i--) {
        const nextW = Math.ceil(width / 2 ** i);
        const nextH = Math.ceil(height / 2 ** i);
        rect = project(rect, w, h, nextW, nextH, 1);
        up[i] = rect;
        w = nextW;
        h = nextH;
    }
    const output = project(rect, w, h, width, height, 0.5);
    return { down, up, output };
}
