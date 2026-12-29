// When skipping every upsample, blend the deepest pair in the output
// so the radius stays continuous as the pyramid gains a level.
export function reconstruction(mode, passes) {
    if ((mode === 'single-pass' && passes > 1) || (mode === 'asymmetric' && passes === 2))
        return { outputLevel: passes, directBlend: true };
    return { outputLevel: mode === 'asymmetric' && passes >= 3 ? 2 : 1, directBlend: false };
}

// Keep a larger output texture through a resize, then return the extra
// space once the smaller size has settled. Never stretch a smaller cache.
export function outputCacheFits(target, width, height, now) {
    if (width > target.width || height > target.height)
        return false;
    if (width === target.width && height === target.height)
        return true;
    return width !== target.usedWidth || height !== target.usedHeight
        || now - target.resizedAt < 2_000_000;
}

export function getKawaseConfiguration(radius) {
    const variance = (radius / 4) ** 2;
    const firstLevelVariance = 3 / 2;
    if (variance <= firstLevelVariance)
        return { passes: 1, blend: variance / firstLevelVariance };

    let accumulatedVariance = firstLevelVariance;
    let passes = 2;
    let levelVariance = 10;
    while (accumulatedVariance + levelVariance < variance) {
        accumulatedVariance += levelVariance;
        levelVariance *= 4;
        passes++;
    }

    return { passes, blend: (variance - accumulatedVariance) / levelVariance };
}

export function getKawaseInputBounds(bounds, width, height, scale, passes) {
    // Cover the downsample and upsample taps, including linear filtering.
    // Align the crop to the coarsest sampling grid.
    const alignment = 2 ** passes;
    // The complete filter chain reaches less than four coarsest-level pixels.
    const padding = 4 * alignment;
    const left = Math.min(width * scale, Math.max(0,
        Math.floor((bounds.x * scale - padding) / alignment) * alignment));
    const top = Math.min(height * scale, Math.max(0,
        Math.floor((bounds.y * scale - padding) / alignment) * alignment));
    const right = Math.max(left, Math.min(width * scale,
        Math.ceil(((bounds.x + bounds.width) * scale + padding) / alignment) * alignment));
    const bottom = Math.max(top, Math.min(height * scale,
        Math.ceil(((bounds.y + bounds.height) * scale + padding) / alignment) * alignment));
    return {
        x: left / scale,
        y: top / scale,
        width: (right - left) / scale,
        height: (bottom - top) / scale,
    };
}

// The two views can have different framebuffer scales. Crop on the shared
// filter grid, not the view's capture grid. Keep the original projection so
// that bilinear taps, odd-sized levels and dithering keep their phase.
export function viewFilterBounds(slice, bounds, width, height, passes) {
    const sx = width / bounds.width;
    const sy = height / bounds.height;
    const area = getKawaseInputBounds({
        x: slice.x * sx, y: slice.y * sy,
        width: slice.width * sx, height: slice.height * sy,
    }, width, height, 1, passes);
    if (area.width === width && area.height === height)
        return null;
    return {
        x: area.x / sx, y: area.y / sy,
        width: area.width / sx, height: area.height / sy,
    };
}

// Capture objects are replaced on repaint. Only the dimensions and the
// destination rectangle determine the slice and its output projection.
export function matchesViewLayout(layout, views, bounds, scale, passes) {
    return layout && layout.width === bounds.width && layout.height === bounds.height
        && layout.scale === scale && layout.passes === passes && layout.views.length === views.length
        && views.every((view, i) => {
            const old = layout.views[i];
            const g = view.geometry;
            return view.identity === old.identity && g.width === old.width && g.height === old.height
                && g.destinationX === old.destinationX && g.destinationY === old.destinationY
                && g.copyWidth === old.copyWidth && g.copyHeight === old.copyHeight;
        });
}

export function viewSlice(geometry, bounds) {
    const { destinationX, destinationY, copyWidth, copyHeight, width, height } = geometry;
    return {
        x: destinationX * bounds.width / width, y: destinationY * bounds.height / height,
        width: copyWidth * bounds.width / width, height: copyHeight * bounds.height / height,
    };
}

// Reuse one pyramid for all views. A rounded level changes the sampling
// interval, so only shorten axes divisible down to the coarsest level.
export function compactViews(views, bounds, scale, passes) {
    const width = bounds.width * scale;
    const height = bounds.height * scale;
    const alignment = 2 ** passes;
    const filters = new Map();
    let w = width % alignment ? bounds.width : 0;
    let h = height % alignment ? bounds.height : 0;
    for (const view of views) {
        const slice = viewSlice(view.geometry, bounds);
        const filter = viewFilterBounds(slice, bounds, width, height, passes);
        if (!filter)
            return null;
        filters.set(view.identity, filter);
        w = Math.max(w, filter.width);
        h = Math.max(h, filter.height);
    }
    if (w === bounds.width && h === bounds.height)
        return null;
    for (const filter of filters.values()) {
        filter.x = Math.min(filter.x, bounds.width - w);
        filter.y = Math.min(filter.y, bounds.height - h);
        filter.width = w;
        filter.height = h;
    }
    return { filters, local: { x: 0, y: 0, width: w, height: h } };
}
