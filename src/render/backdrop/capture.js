import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Mtk from 'gi://Mtk';
import St from 'gi://St';
import { DelayedRelease } from '../delayed_release.js';
import { BackdropOutputEffect } from './output.js';
import { drawBackdropMesh, ensureBackdropMeshSource, getBackdropMesh } from './deformation.js';
import { registerBackdrop, unregisterBackdrop, queueBackdropRedraw } from './damage.js';
import { get_painted_view, get_view_framebuffer, get_view_paint } from './painted_view.js';
import { get_snippet } from '../shader/snippet_cache.js';
import {
    getTextureCapacity,
    largestViewSize,
    TEXTURE_REGION_SOURCE,
    TextureRegion,
    textureFits,
    textureRegionDeclarations,
} from '../shader/texture_region.js';

const PIXEL_EPSILON = 1 / 1024;
// a clone that stopped being painted, like a workspace thumbnail once the overview closes
const CLONE_TARGET_LIFETIME_US = 1000000;
const CAPTURE_TEXTURE_REGION = 'bms_capture_region';

function getCaptureSnippet() {
    return get_snippet(CAPTURE_TEXTURE_REGION, () => {
        const snippet = Cogl.Snippet.new(
            Cogl.SnippetHook.TEXTURE_LOOKUP,
            `${textureRegionDeclarations(CAPTURE_TEXTURE_REGION)}\n${TEXTURE_REGION_SOURCE}`,
            null
        );
        snippet.set_replace(
            `cogl_texel = bms_sample_region(cogl_sampler, cogl_tex_coord.st, ${CAPTURE_TEXTURE_REGION});`
        );
        return snippet;
    });
}

// Mutter 48 renamed `cogl_blit_framebuffer()` to `cogl_framebuffer_blit()`
const blitFramebuffer = Cogl.Framebuffer.prototype.blit
    ? (source, ...args) => source.blit(...args)
    : Cogl.blit_framebuffer;

function framebufferCorners(actor, framebuffer) {
    // rows of the modelview-projection matrix, which transforms row vectors
    const m = framebuffer.get_modelview_matrix()
        .multiply(framebuffer.get_projection_matrix())
        .to_float();
    const viewportX = framebuffer.get_viewport_x();
    const viewportY = framebuffer.get_viewport_y();
    const viewportWidth = framebuffer.get_viewport_width();
    const viewportHeight = framebuffer.get_viewport_height();
    return [[0, 0], [actor.width, 0], [0, actor.height], [actor.width, actor.height]]
        .map(([x, y]) => {
            const w = x * m[3] + y * m[7] + m[15];
            return [
                viewportX + ((x * m[0] + y * m[4] + m[12]) / w + 1) * viewportWidth / 2,
                viewportY + (1 - (x * m[1] + y * m[5] + m[13]) / w) * viewportHeight / 2,
            ];
        });
}

/// The geometry of the actor in a stage view's framebuffer, from its position on the stage.
function viewCorners(actor, view) {
    const layout = view.layout;
    const scale = view.get_scale();
    return actor.get_abs_allocation_vertices()
        .map(vertex => [(vertex.x - layout.x) * scale, (vertex.y - layout.y) * scale]);
}

/// Mirrors when Clutter paints an actor offscreen for its offscreen redirect. Its paint opacity is
/// overridden to opaque while that happens, so the opacity is computed from its parent instead.
function isRedirectedOffscreen(actor) {
    const redirect = actor.offscreen_redirect;
    if (redirect & (Clutter.OffscreenRedirect.ALWAYS | Clutter.OffscreenRedirect.ON_IDLE))
        return true;
    if (!(redirect & Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY))
        return false;
    const parentOpacity = actor.get_parent().get_paint_opacity();
    return actor.opacity * parentOpacity < 255 * 255 && actor.has_overlaps();
}

function isPaintedOffscreen(actor) {
    return isRedirectedOffscreen(actor) || actor.get_effects()
        .some(effect => effect instanceof Clutter.OffscreenEffect && effect.enabled);
}

/// Like a window dimmed by GNOME Shell while it has an attached modal dialog, whose offscreen holds
/// none of what is behind it. An offscreen around the windows too, like the grayscale of screen time
/// limits, already holds what is behind, while the stage view only has the last frame.
function isBackdropOutsideOffscreen(actor) {
    let outermost = null;
    for (let ancestor = actor.get_parent(); ancestor; ancestor = ancestor.get_parent()) {
        if (isPaintedOffscreen(ancestor))
            outermost = ancestor;
    }
    return outermost !== null && !outermost.contains(global.window_group);
}

function geometryFromCorners(corners, framebuffer) {
    if (!corners.flat().every(Number.isFinite))
        return null;

    const xs = corners.map(point => point[0]);
    const ys = corners.map(point => point[1]);
    const sourceX = Math.floor(Math.min(...xs) + PIXEL_EPSILON);
    const sourceY = Math.floor(Math.min(...ys) + PIXEL_EPSILON);
    const width = Math.max(1, Math.ceil(Math.max(...xs) - PIXEL_EPSILON) - sourceX);
    const height = Math.max(1, Math.ceil(Math.max(...ys) - PIXEL_EPSILON) - sourceY);

    const clippedSourceX = Math.max(0, sourceX);
    const clippedSourceY = Math.max(0, sourceY);
    const destinationX = clippedSourceX - sourceX;
    const destinationY = clippedSourceY - sourceY;
    const copyWidth = Math.max(0, Math.min(
        width - destinationX,
        framebuffer.get_width() - clippedSourceX
    ));
    const copyHeight = Math.max(0, Math.min(
        height - destinationY,
        framebuffer.get_height() - clippedSourceY
    ));

    return {
        sourceX: clippedSourceX,
        sourceY: clippedSourceY,
        destinationX,
        destinationY,
        copyWidth,
        copyHeight,
        width,
        height,
    };
}

function offscreenOrigin([stageX, stageY], [bufferX, bufferY], scale) {
    return { x: stageX - bufferX / scale, y: stageY - bufferY / scale, scale };
}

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
    for (let i = 0; i < rows.length - 1; i++) {
        const top = rows[i];
        const bandBottom = rows[i + 1];
        const intervals = rectangles
            .filter(rect => rect.y <= top && rect.y + rect.height >= bandBottom)
            .map(rect => [rect.x, rect.x + rect.width]);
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
    for (let i = 0; i < yEdges.length - 1; i++) {
        const y = yEdges[i];
        const yEnd = yEdges[i + 1];
        let intervals = y - steps < topEdge || y + steps >= bottomEdge ? [] : null;
        for (const band of intervals === null ? bands : []) {
            if (band.bottom <= y - steps || band.top > y + steps)
                continue;
            intervals = intervals === null
                ? band.intervals
                : intersectIntervals(intervals, band.intervals);
            if (intervals.length === 0)
                break;
        }
        if (intervals === null)
            intervals = [];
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

function captureRectangles(paintContext, view, geometry, origin) {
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
        // Track overlap before stepping in: a narrow damage can leave nothing to copy yet
        // still make the capture stale.
        let overlaps = false;
        const iterator = new Mtk.RegionIterator();
        for (iterator.init(damage); !iterator.at_end(); iterator.next()) {
            const rect = iterator.rectangle;
            const x = Math.floor((rect.x - layout.x) * scale);
            const y = Math.floor((rect.y - layout.y) * scale);
            const mappedRect = {
                x, y,
                width: Math.ceil((rect.x + rect.width - layout.x) * scale) - x,
                height: Math.ceil((rect.y + rect.height - layout.y) * scale) - y,
            };
            mapped.push(mappedRect);
            if (overlapsCapture(mappedRect, sourceX, sourceY, right, bottom))
                overlaps = true;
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
                overlaps,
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
        return { rectangles, overlaps };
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

function coversCapture(rectangles, geometry) {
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

export const BackdropCaptureEffect = GObject.registerClass({
    GTypeName: 'BmsBackdropCaptureEffect',
}, class BackdropCaptureEffect extends Clutter.Effect {
    _init(contentActor, hiddenRelease) {
        super._init();
        this.hiddenRelease = hiddenRelease;
        this.cloneRelease = new DelayedRelease(() => this.releaseClones());
        this.target = null;
        this.targets = new Map();
        this.cloneTargets = new Map();
        this.cloneViewPaint = -1;
        this.clonesPainted = 0;
        this.viewDestroyIds = new Map();
        this.actorGeometry = null;
        this.output = new St.Widget();
        this.output.add_constraint(new Clutter.BindConstraint({
            source: contentActor,
            coordinate: Clutter.BindCoordinate.SIZE,
        }));
        this.output.add_effect(new BackdropOutputEffect(this));
        this.output.connect('destroy', () => this.output = null);
        contentActor.add_child(this.output);
    }

    ensureFramebuffer(targets, key, width, height, sourceFramebuffer, view) {
        const context = sourceFramebuffer.get_context();
        const cached = targets.get(key);
        const reusable = cached?.context === context
            && (!view || cached.sourceFramebuffer === sourceFramebuffer);
        if (reusable && textureFits(cached, width, height, cached.width, cached.height)) {
            if (cached.usedWidth !== width || cached.usedHeight !== height) {
                cached.usedWidth = width;
                cached.usedHeight = height;
                cached.framebuffer.clear4f(Cogl.BufferBit.COLOR, 0, 0, 0, 0);
                cached.region.update(cached);
                cached.valid = false;
            }
            this.target = cached;
            return;
        }

        let textureWidth = width;
        let textureHeight = height;
        if (reusable) {
            const limit = largestViewSize();
            textureWidth = getTextureCapacity(width, cached.width, limit.width);
            textureHeight = getTextureCapacity(height, cached.height, limit.height);
        }
        const texture = Cogl.Texture2D.new_with_size(context, textureWidth, textureHeight);
        texture.set_components(Cogl.TextureComponents.RGBA);
        texture.allocate();

        const framebuffer = Cogl.Offscreen.new_with_texture(texture);
        framebuffer.allocate();
        framebuffer.clear4f(Cogl.BufferBit.COLOR, 0, 0, 0, 0);

        const pipeline = Cogl.Pipeline.new(context);
        pipeline.set_layer_texture(0, texture);
        pipeline.set_layer_filters(
            0,
            Cogl.PipelineFilter.LINEAR,
            Cogl.PipelineFilter.LINEAR
        );
        pipeline.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
        pipeline.add_layer_snippet(0, getCaptureSnippet());

        this.target = {
            texture, framebuffer, pipeline, context,
            width: textureWidth,
            height: textureHeight,
            usedWidth: width,
            usedHeight: height,
            region: new TextureRegion(pipeline, CAPTURE_TEXTURE_REGION),
            sourceFramebuffer: view ? sourceFramebuffer : null,
            valid: false,
        };
        this.target.region.update(this.target);
        targets.set(key, this.target);
        if (view && !this.viewDestroyIds.has(view))
            this.viewDestroyIds.set(view, view.connect('destroy', () => this.releaseView(view)));
    }

    /// Clones are painted at their own size and place, like window previews in the overview and
    /// their workspace thumbnails, so each keeps its own capture instead of overwriting another's.
    /// They are painted in the same order every time, which keeps a clone on the same capture while
    /// it animates.
    cloneTargetsFor(view) {
        let targets = this.cloneTargets.get(view);
        if (!targets) {
            targets = new Map();
            this.cloneTargets.set(view, targets);
        }

        const now = GLib.get_monotonic_time();
        for (const [key, target] of targets) {
            if (now - target.lastUsed > CLONE_TARGET_LIFETIME_US)
                targets.delete(key);
        }
        return targets;
    }

    releaseView(view) {
        if (this.target && [this.targets.get(view), ...this.cloneTargets.get(view)?.values() ?? []]
            .includes(this.target))
            this.target = null;
        this.targets.delete(view);
        this.cloneTargets.delete(view);
        view.disconnect(this.viewDestroyIds.get(view));
        this.viewDestroyIds.delete(view);
    }

    setDeformEffect(effect) {
        if (effect === this.deformEffect)
            return;

        this.deformEffect = effect;
        for (const target of this.targets.values()) {
            target.geometry = null;
            target.mesh = null;
            target.meshSource = null;
        }
        this.get_actor()?.queue_redraw();
    }

    captureDeformedBackdrop(paintContext, view, framebuffer, mesh, geometry) {
        const bounds = geometryFromCorners(mesh.points, framebuffer);
        if (!bounds?.copyWidth || !bounds.copyHeight) {
            this.target.geometry = null;
            return;
        }

        const source = ensureBackdropMeshSource(this.target, bounds);
        const { rectangles, overlaps } = captureRectangles(paintContext, view, bounds);
        for (const rect of rectangles) {
            blitFramebuffer(framebuffer, source.framebuffer, rect.x, rect.y,
                rect.x - bounds.sourceX, rect.y - bounds.sourceY, rect.width, rect.height);
        }
        drawBackdropMesh(this.target, source, mesh);
        const covered = coversCapture(rectangles, bounds);
        if (covered) {
            source.needsFullCapture = false;
            this.target.valid = true;
        }
        // the entire window-local texture is used, it is transparent where this view has no pixels
        Object.assign(geometry, {
            destinationX: 0, destinationY: 0, copyWidth: geometry.width, copyHeight: geometry.height,
        });
        if (!covered && (overlaps || source.needsFullCapture || !this.target.valid))
            this.deformEffect.get_actor()?.queue_redraw();
    }

    vfunc_paint_node(node, paintContext) {
        const actor = this.get_actor();
        let sourceFramebuffer = get_view_framebuffer(paintContext);
        if (!sourceFramebuffer) {
            // like a screenshot taken while another extension copies the surface every frame
            if (this.target?.inClone && !actor.is_in_clone_paint())
                this.target = this.onScreenTarget();
            node.add_child(new Clutter.ActorNode(actor, -1));
            return;
        }

        const painted_view = get_painted_view();
        let view = painted_view.get_framebuffer() === sourceFramebuffer ? painted_view : null;
        const inClone = actor.is_in_clone_paint();
        // A clone of a surface that is on screen, like an alt-tab thumbnail, a dock preview or the
        // magnifier, shows the backdrop captured on screen. A backdrop of its own would end up in
        // the offscreens the surface shares with its clones, like those of the blur and of rounded
        // corners, and the surface reuses them when it is painted again without a redraw: it would
        // flicker between both backdrops, more so when another monitor paints the clone first.
        if (inClone && actor.mapped) {
            const onScreen = this.onScreenTarget();
            if (onScreen) {
                this.target = onScreen;
                node.add_child(new Clutter.ActorNode(actor, -1));
                return;
            }
        }
        // a clone still shows a hidden surface, like a window of another workspace in the overview
        if (!actor.mapped)
            this.hiddenRelease.queue();
        let geometry, mesh, offscreenCorner;
        if (!view && !inClone && isBackdropOutsideOffscreen(actor)) {
            // an ancestor is painted offscreen, so capture what is behind it from the stage view
            view = painted_view;
            const corners = viewCorners(actor, view);
            if (this.deformEffect)
                mesh = getBackdropMesh(this.deformEffect, sourceFramebuffer,
                    framebufferCorners(actor, sourceFramebuffer), corners);
            sourceFramebuffer = view.get_framebuffer();
            geometry = geometryFromCorners(corners, sourceFramebuffer);
        } else {
            const corners = framebufferCorners(actor, sourceFramebuffer);
            geometry = geometryFromCorners(corners, sourceFramebuffer);
            if (!view && !inClone)
                offscreenCorner = corners[0];
        }
        if (!geometry)
            return;
        if (inClone) {
            this.cloneRelease.queue();
            if (this.cloneViewPaint !== get_view_paint()) {
                this.cloneViewPaint = get_view_paint();
                this.clonesPainted = 0;
            }
            this.ensureFramebuffer(this.cloneTargetsFor(view), this.clonesPainted++,
                geometry.width, geometry.height, sourceFramebuffer, view);
        } else {
            const actorGeometry = actor.get_abs_allocation_vertices()
                .flatMap(vertex => [vertex.x, vertex.y, vertex.z]);
            if (!this.actorGeometry?.every((value, i) => value === actorGeometry[i])) {
                for (const target of this.targets.values())
                    target.geometry = null;
                this.actorGeometry = actorGeometry;
            }
            this.ensureFramebuffer(this.targets, view,
                geometry.width, geometry.height, sourceFramebuffer, view);
        }

        this.target.geometry = geometry;
        this.target.inClone = inClone;
        this.target.lastUsed = GLib.get_monotonic_time();
        if (mesh) {
            this.captureDeformedBackdrop(paintContext, view, sourceFramebuffer, mesh, geometry);
            node.add_child(new Clutter.ActorNode(actor, -1));
            return;
        }

        const origin = offscreenCorner && offscreenOrigin(
            this.actorGeometry, offscreenCorner, actor.get_resource_scale()
        );
        const { rectangles, overlaps } = captureRectangles(paintContext, view, geometry, origin);
        for (const rect of rectangles) {
            if (rect.width <= 0 || rect.height <= 0)
                continue;
            blitFramebuffer(sourceFramebuffer,
                this.target.framebuffer,
                rect.x,
                rect.y,
                geometry.destinationX + rect.x - geometry.sourceX,
                geometry.destinationY + rect.y - geometry.sourceY,
                rect.width,
                rect.height
            );
        }

        node.add_child(new Clutter.ActorNode(actor, -1));
        const covered = coversCapture(rectangles, geometry);
        if (covered)
            this.target.valid = true;
        if (view && !covered && (overlaps || !this.target.valid))
            queueBackdropRedraw(actor);
    }

    vfunc_set_actor(actor) {
        if (!actor)
            this.release();

        super.vfunc_set_actor(actor);
        if (actor)
            registerBackdrop(this);
    }

    /// The captures the surface is drawn from: clones and paints outside a stage view, like
    /// screencasts, only show their own, while each view only captures its part of the surface.
    outputTargets() {
        const current = this.target;
        if (!current)
            return [];
        if (current.inClone || current === this.targets.get(null))
            return [current];
        return [...this.targets.entries()]
            .filter(([view, target]) => view && target.geometry)
            .map(([, target]) => target);
    }

    /// A capture of the surface where it is on screen, standing for all of them in outputTargets.
    onScreenTarget() {
        return [...this.targets].find(([view, target]) => view && target.geometry)?.[1] ?? null;
    }

    /// The capture, when it alone holds the whole surface and can stand for its drawing.
    wholeTarget() {
        const targets = this.outputTargets();
        if (targets.length !== 1)
            return null;

        const [target] = targets;
        const geometry = target.geometry;
        const whole = geometry?.destinationX === 0 && geometry.destinationY === 0
            && geometry.copyWidth === geometry.width && geometry.copyHeight === geometry.height;
        return whole ? target : null;
    }

    /// The clones that showed the surface are gone, like the window previews of a closed overview.
    releaseClones() {
        if (this.target?.inClone)
            this.target = null;
        this.cloneTargets.clear();
    }

    releaseTargets() {
        this.cloneRelease.cancel();
        for (const view of [...this.viewDestroyIds.keys()])
            this.releaseView(view);
        this.targets.clear();
        this.cloneTargets.clear();
        this.target = null;
        this.actorGeometry = null;
    }

    release() {
        unregisterBackdrop(this);
        this.deformEffect = null;
        if (this.output)
            this.output.destroy();
        this.releaseTargets();
    }
});
