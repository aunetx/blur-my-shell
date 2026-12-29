import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Mtk from 'gi://Mtk';
import St from 'gi://St';
import { DelayedRelease } from '../delayed_release.js';
import { BackdropOutputEffect } from './output.js';
import { drawBackdropMesh, ensureBackdropMeshSource, getBackdropMesh } from './deformation.js';
import { captureRectangles, coversCapture } from './capture_damage.js';
import { limitCapture, partialEnabled, stats } from '../../effects/blur/benchmark.js';
import { coversFractionalHalo, localDamageBounds, kawaseDamage, redrawClip } from '../../effects/blur/kawase_damage.js';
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
        this.revision = 0;
        this.reusableCapture = null;
        this.cadence = null;
        this.deferred = false;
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
        stats?.allocate(textureWidth, textureHeight);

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
            identity: {},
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
        this.sharedViews = null;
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

    invalidateGeometry() {
        this.actorGeometry = null;
        this.reusableCapture = null;
        this.damage = null;
    }

    planDamage(actor, view, rectangles, geometry, rect) {
        const { width, height, copyWidth, copyHeight } = geometry;
        const scale = view.get_scale();
        const fractional = !Number.isInteger(scale);
        if (width !== copyWidth || height !== copyHeight
            || this.target.needsFullCapture || !actor.queue_redraw_with_clip)
            return null;
        const pending = this.target.pendingDamage;
        if (pending && pending.scale !== scale)
            return null;
        if (fractional) {
            const [x, y, , right, top, , left, bottom] = this.actorGeometry;
            if (Math.abs(right - x - actor.width) > PIXEL_EPSILON
                || Math.abs(bottom - y - actor.height) > PIXEL_EPSILON
                || Math.abs(top - y) > PIXEL_EPSILON || Math.abs(left - x) > PIXEL_EPSILON
                || Math.abs(width - actor.width * scale) >= 2 || Math.abs(height - actor.height * scale) >= 2)
                return null;
            if (pending && (rectangles.length !== 1
                || !coversFractionalHalo(rect, pending.output, pending.clip, scale)))
                return null;
        } else if (width !== actor.width * scale || height !== actor.height * scale) {
            return null;
        } else if (pending) {
            const clip = pending.clip;
            // A new change outside the requested halo, or a missed part of
            // that halo, needs a complete redraw before reusing the cache.
            if (rect.x < clip.x * scale || rect.y < clip.y * scale
                || rect.x + rect.width > (clip.x + clip.width) * scale
                || rect.y + rect.height > (clip.y + clip.height) * scale
                || !coversCapture(rectangles, {
                    sourceX: geometry.sourceX + clip.x * scale,
                    sourceY: geometry.sourceY + clip.y * scale,
                    copyWidth: clip.width * scale,
                    copyHeight: clip.height * scale,
                }))
                return null;
        }
        const { partialPasses, outputLevel } = this.cadence;
        const damage = kawaseDamage(rect, width, height, partialPasses, outputLevel);
        const out = damage.output;
        if (out.width * out.height >= width * height * 0.75)
            return null;
        damage.scale = scale;
        damage.clip = new Mtk.Rectangle(redrawClip(out, scale, actor.width, actor.height));
        return damage;
    }

    captureDeformedBackdrop(paintContext, view, framebuffer, mesh, geometry) {
        const bounds = geometryFromCorners(mesh.points, framebuffer);
        if (!bounds?.copyWidth || !bounds.copyHeight) {
            this.target.geometry = null;
            return;
        }

        const source = ensureBackdropMeshSource(this.target, bounds);
        const { rectangles, overlaps } = captureRectangles(paintContext, view, bounds);
        stats?.capture(rectangles);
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
        this.reusableCapture = null;
        this.sharedViews = null;
        this.deferred = false;
        this.damage = null;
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

        const previous = this.target.geometry;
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
        const views = !inClone && this.targets.size > 1 ? this.outputTargets() : null;
        const singleView = !inClone && (!views || views.length === 1);
        if (singleView && this.target.valid)
            this.reusableCapture = this.target.identity;

        const sameRegion = previous && previous.width === geometry.width && previous.height === geometry.height
            && previous.sourceX === geometry.sourceX && previous.sourceY === geometry.sourceY
            && previous.destinationX === geometry.destinationX && previous.destinationY === geometry.destinationY
            && previous.copyWidth === geometry.copyWidth && previous.copyHeight === geometry.copyHeight;
        const stable = limitCapture && view && overlaps && this.reusableCapture && sameRegion
            && this.cadence?.geometry === this.actorGeometry && this.cadence?.capture === this.reusableCapture;
        const pending = this.target.pendingDamage;
        if (stable && partialEnabled && this.cadence.partialPasses && rectangles.length) {
            const rect = localDamageBounds(rectangles, geometry);
            if (rect)
                this.damage = this.planDamage(actor, view, rectangles, geometry, rect);
            else if (stats)
                stats.globalBypasses++;
        }

        // Only read pixels Mutter has repainted. If a capture is skipped,
        // ask for the changed region and the surrounding blur on the next paint.
        if (stable && this.cadence.canDefer(this, this.target.lastUsed)) {
            this.deferred = true;
            if (stats)
                stats.deferredCaptures++;
            node.add_child(new Clutter.ActorNode(actor, -1));
            if (this.damage) {
                this.target.pendingDamage = pending ?? this.damage;
                actor.queue_redraw_with_clip(this.target.pendingDamage.clip);
            } else {
                this.target.needsFullCapture = true;
                queueBackdropRedraw(actor);
            }
            return;
        }
        stats?.capture(rectangles);
        let copied = false;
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
            copied = true;
        }

        if (copied)
            this.revision++;
        node.add_child(new Clutter.ActorNode(actor, -1));
        const covered = coversCapture(rectangles, geometry);
        if (covered) {
            this.target.needsFullCapture = false;
            this.target.valid = true;
        }
        // One view can reuse a clipped capture. Crossing displays needs
        // every contributing view to refresh its own part of the backdrop.
        if (singleView && this.target.valid)
            this.reusableCapture = this.target.identity;
        // Keep copying both inputs even when one output is throttled: its
        // neighbour may still need fresh pixels from across the seam.
        else if (view && sameRegion && views?.length > 1
            && views.every(t => t.valid && t.geometry.copyWidth && t.geometry.copyHeight))
            this.sharedViews = views;
        if (overlaps || covered)
            this.target.pendingDamage = null;
        if (this.damage) {
            // Don't feed the halo requested by the previous paint back
            // into the next one: the clip would grow even on a still scene.
            if (!pending) {
                this.target.pendingDamage = this.damage;
                actor.queue_redraw_with_clip(this.damage.clip);
            }
        } else if (view && !covered && (overlaps || !this.target.valid || this.target.needsFullCapture)) {
            queueBackdropRedraw(actor);
        }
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
        this.invalidateGeometry();
    }

    release() {
        unregisterBackdrop(this);
        this.deformEffect = null;
        if (this.output)
            this.output.destroy();
        this.releaseTargets();
    }
});
