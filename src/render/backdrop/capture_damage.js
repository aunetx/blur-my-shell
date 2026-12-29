import Mtk from 'gi://Mtk';
import { redrawClip } from '../../effects/blur/kawase_damage.js';

function overlapsCapture(rect, sourceX, sourceY, right, bottom) {
    return rect.x < right && rect.x + rect.width > sourceX
        && rect.y < bottom && rect.y + rect.height > sourceY;
}

function mergeIntervals(intervals) {
    if (intervals.length === 0)
        return [];
    intervals.sort((a, b) => a[0] - b[0]);
    const merged = [intervals[0].slice()];
    for (let i = 1; i < intervals.length; i++) {
        const last = merged[merged.length - 1];
        if (intervals[i][0] <= last[1])
            last[1] = Math.max(last[1], intervals[i][1]);
        else
            merged.push(intervals[i].slice());
    }
    return merged;
}

function intersectIntervals(a, b) {
    const intersection = [];
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
        const left = Math.max(a[i][0], b[j][0]);
        const right = Math.min(a[i][1], b[j][1]);
        if (left < right)
            intersection.push([left, right]);
        if (a[i][1] < b[j][1])
            i++;
        else
            j++;
    }
    return intersection;
}

function sameIntervals(a, b) {
    return a.length === b.length
        && a.every(([start, end], i) => start === b[i][0] && end === b[i][1]);
}

function sortedUnique(values) {
    values.sort((a, b) => a - b);
    return values.filter((value, i) => i === 0 || value !== values[i - 1]);
}

/// Steps the outer boundary in by whole pixels and clips it to the capture, keeping
/// adjoining rectangles joined at their shared edges. Doing this on rectangles avoids the
/// cost of a Mtk region copy and intersection for every shifted edge.
function erodeRectangles(rectangles, steps, geometry) {
    const { sourceX, sourceY, copyWidth, copyHeight } = geometry;
    const right = sourceX + copyWidth;
    const bottom = sourceY + copyHeight;

    const rowEdges = [];
    for (const rect of rectangles)
        rowEdges.push(rect.y, rect.y + rect.height);
    const rows = sortedUnique(rowEdges);
    const bands = [];
    let firstRect = 0;
    for (let i = 0; i < rows.length - 1; i++) {
        const top = rows[i];
        const bandBottom = rows[i + 1];
        while (firstRect < rectangles.length && rectangles[firstRect].y + rectangles[firstRect].height <= top)
            firstRect++;
        const intervals = [];
        for (let j = firstRect; j < rectangles.length && rectangles[j].y <= top; j++) {
            const rect = rectangles[j];
            intervals.push([rect.x, rect.x + rect.width]);
        }
        bands.push({ top, bottom: bandBottom, intervals: mergeIntervals(intervals) });
    }

    const topEdge = rows[0];
    const bottomEdge = rows[rows.length - 1];
    const outputRows = [sourceY, bottom];
    for (const row of rows) {
        for (const edge of [row - steps, row + steps]) {
            if (edge > sourceY && edge < bottom)
                outputRows.push(edge);
        }
    }

    const result = [];
    let previous = null;
    const flush = () => {
        if (!previous)
            return;
        for (const [x, rectRight] of previous.intervals) {
            result.push({
                x, y: previous.top,
                width: rectRight - x, height: previous.bottom - previous.top,
            });
        }
    };
    const yEdges = sortedUnique(outputRows);
    let firstBand = 0;
    for (let i = 0; i < yEdges.length - 1; i++) {
        const y = yEdges[i];
        const yEnd = yEdges[i + 1];
        while (firstBand < bands.length && bands[firstBand].bottom <= y - steps)
            firstBand++;
        let intervals = y - steps >= topEdge && y + steps < bottomEdge
            ? bands[firstBand].intervals : [];
        for (let j = firstBand + 1; j < bands.length && intervals.length > 0; j++) {
            if (bands[j].top > y + steps)
                break;
            intervals = intersectIntervals(intervals, bands[j].intervals);
        }
        const eroded = [];
        for (const [start, end] of intervals) {
            const left = Math.max(sourceX, start + steps);
            const rectRight = Math.min(right, end - steps);
            if (rectRight > left)
                eroded.push([left, rectRight]);
        }
        if (eroded.length === 0) {
            flush();
            previous = null;
        } else if (previous && previous.bottom === y && sameIntervals(previous.intervals, eroded)) {
            previous.bottom = yEnd;
        } else {
            flush();
            previous = { top: y, bottom: yEnd, intervals: eroded };
        }
    }
    flush();
    return result;
}

export function captureRectangles(paintContext, view, geometry, origin) {
    const { sourceX, sourceY, copyWidth, copyHeight } = geometry;
    const full = { x: sourceX, y: sourceY, width: copyWidth, height: copyHeight };
    const damage = paintContext.get_redraw_clip();
    if (!damage || (!view && !origin))
        return { rectangles: [full], overlaps: true };

    const layout = view ? view.layout : origin;
    const scale = view ? view.get_scale() : origin.scale;
    // Mutter only repaints its framebuffer clip, and hands us that clip grown out to logical
    // pixels. At fractional scales the grown clip reaches past the repainted pixels, which can
    // still hold an older frame, so the damage is stepped in by a logical pixel. Stepping every
    // rectangle in separately would leave the pixels shared by adjoining rectangles unset; the
    // damage is kept as one region in physical pixels, stepped in only at its outer boundary,
    // and only where that boundary lies inside the capture.
    if (!Number.isInteger(scale)) {
        // a logical pixel of safety, plus the pixel the outward mapping can add
        const inset = Math.ceil(scale) + 1;
        const right = sourceX + copyWidth;
        const bottom = sourceY + copyHeight;
        const mapped = [];
        const iterator = new Mtk.RegionIterator();
        let clip = damage;
        if (damage.num_rectangles() > 2) {
            const x = Math.floor(layout.x + sourceX / scale) - 1;
            const y = Math.floor(layout.y + sourceY / scale) - 1;
            clip = damage.copy();
            clip.intersect_rectangle(new Mtk.Rectangle({
                x, y,
                width: Math.ceil(layout.x + right / scale) + 1 - x,
                height: Math.ceil(layout.y + bottom / scale) + 1 - y,
            }));
        }
        for (iterator.init(clip); !iterator.at_end(); iterator.next()) {
            const rect = iterator.rectangle;
            const x = Math.floor((rect.x - layout.x) * scale);
            const y = Math.floor((rect.y - layout.y) * scale);
            const mappedRect = {
                x, y,
                width: Math.ceil((rect.x + rect.width - layout.x) * scale) - x,
                height: Math.ceil((rect.y + rect.height - layout.y) * scale) - y,
            };
            if (overlapsCapture(mappedRect, sourceX, sourceY, right, bottom))
                mapped.push(mappedRect);
        }
        if (mapped.length === 0)
            return { rectangles: [], overlaps: false };
        if (mapped.length === 1) {
            const rect = mapped[0];
            const left = rect.x <= sourceX ? sourceX : rect.x + inset;
            const top = rect.y <= sourceY ? sourceY : rect.y + inset;
            const rectRight = rect.x + rect.width >= right ? right : rect.x + rect.width - inset;
            const rectBottom = rect.y + rect.height >= bottom ? bottom : rect.y + rect.height - inset;
            return {
                rectangles: rectRight > left && rectBottom > top
                    ? [{ x: left, y: top, width: rectRight - left, height: rectBottom - top }]
                    : [],
                overlaps: true,
            };
        }
        // A damage edge reaching the capture edge has no stale pixels beyond it, so it keeps
        // its coverage; extend it past the capture before stepping the joined damage in.
        const padded = mapped.map(rect => {
            let left = rect.x;
            let top = rect.y;
            let rectRight = rect.x + rect.width;
            let rectBottom = rect.y + rect.height;
            if (left <= sourceX)
                left -= inset;
            if (top <= sourceY)
                top -= inset;
            if (rectRight >= right)
                rectRight += inset;
            if (rectBottom >= bottom)
                rectBottom += inset;
            return { x: left, y: top, width: rectRight - left, height: rectBottom - top };
        });
        const rectangles = erodeRectangles(padded, inset, geometry);
        return { rectangles, overlaps: true };
    }

    // Integer scales map logical rectangles exactly onto physical pixels.
    const start = (logical, limit) => Math.floor(logical * scale) <= limit
        ? limit : Math.ceil(logical * scale);
    const end = (logical, limit) => Math.ceil(logical * scale) >= limit
        ? limit : Math.floor(logical * scale);

    const rectangles = [];
    let overlaps = false;
    const iterator = new Mtk.RegionIterator();
    for (iterator.init(damage); !iterator.at_end(); iterator.next()) {
        const rect = iterator.rectangle;
        const x = start(rect.x - layout.x, sourceX);
        const y = start(rect.y - layout.y, sourceY);
        const right = end(rect.x + rect.width - layout.x, sourceX + copyWidth);
        const bottom = end(rect.y + rect.height - layout.y, sourceY + copyHeight);
        if (right > x && bottom > y) {
            rectangles.push({ x, y, width: right - x, height: bottom - y });
            overlaps = true;
        }
    }
    return { rectangles, overlaps };
}

export function coversCapture(rectangles, geometry) {
    if (rectangles.length === 1) {
        const rect = rectangles[0];
        return rect.x === geometry.sourceX && rect.y === geometry.sourceY
            && rect.width === geometry.copyWidth && rect.height === geometry.copyHeight;
    }
    const bounds = new Mtk.Rectangle({
        x: geometry.sourceX,
        y: geometry.sourceY,
        width: geometry.copyWidth,
        height: geometry.copyHeight,
    });
    const uncovered = Mtk.Region.create_rectangle(bounds);
    for (const rect of rectangles)
        uncovered.subtract_rectangle(new Mtk.Rectangle(rect));
    return uncovered.is_empty();
}

export function cancelSettlement(target) {
    if (target?.settlement) {
        target.settlement.stage.disconnect(target.settlement.id);
        target.settlement = null;
    }
}

// Clutter merges fresh damage into our requested redraw. Even an exact
// match can contain changed pixels whose blur reaches outside that clip.
// Wait for a quiet update so continuous motion keeps its normal clip size.
export function queueDamageRedraw(actor, view, target, pending) {
    if (!pending) {
        target.pendingDamage = target.damage;
        actor.queue_redraw_with_clip(target.damage.clip);
        return;
    }
    // Never feed the final repair back into the damage expansion.
    if (pending.settling)
        return;

    const { output, scale } = target.damage;
    if (target.settlement) {
        const state = target.settlement;
        state.output = state.output.union(new Mtk.Rectangle(output));
        state.changed = true;
        return;
    }

    const state = { stage: actor.get_stage(), output: new Mtk.Rectangle(output), changed: true };
    target.settlement = state;
    state.id = state.stage.connect('after-update', (stage, updatedView) => {
        if (updatedView !== view)
            return;
        if (state.changed) {
            state.changed = false;
            stage.schedule_update();
            return;
        }
        if (target.pendingDamage)
            return;
        cancelSettlement(target);
        if (!actor.mapped)
            return;
        const clip = new Mtk.Rectangle(redrawClip(state.output, scale, actor.width, actor.height));
        target.pendingDamage = { clip, scale, output: state.output, settling: true };
        actor.queue_redraw_with_clip(clip);
    });
}
