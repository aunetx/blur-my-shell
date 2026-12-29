import GObject from 'gi://GObject';
import GLib from 'gi://GLib';

import * as utils from '../../conveniences/utils.js';
import { DelayedRelease } from '../../render/delayed_release.js';
import { getEffectBounds } from '../../render/effect_bounds.js';
import { get_view_framebuffer } from '../../render/backdrop/painted_view.js';
import { addRectangle, setPaintOpacity } from '../../render/paint_nodes.js';
import { DEFAULT_PARAMS, PROPERTIES } from './dual_kawase_params.js';
import { FusedEffects } from './fused_effects.js';
import {
    getKawaseConfiguration,
    getKawaseInputBounds,
    outputCacheFits,
    reconstruction,
    compactViews,
    matchesViewLayout,
    viewSlice,
    viewFilterBounds,
} from './kawase_sampling.js';
import { cacheOutput, limited, mode, stats } from './benchmark.js';
import { BlurCadence } from './cadence.js';
import {
    DOWNSAMPLE_CODE,
    DOWNSAMPLE_DECLARATIONS,
    ORIGINAL_REGION,
    SOURCE_REGION,
    UPSAMPLE_CODE,
    UPSAMPLE_DECLARATIONS,
    UPSAMPLE_OUTPUT_DECLARATIONS,
    upsampleOutputCode,
    addPassNode,
    clipLayer,
    createPassPipeline,
    createRenderTarget,
    levelSize,
    projectRenderTarget,
    resizeRenderTarget,
    setFloat,
    setInt,
    setOverwrite,
    setVector2,
} from './kawase_passes.js';
import {
    getTextureCapacity,
    largestViewSize,
    SURFACE_SAMPLING_SOURCE,
    SURFACE_TEXTURE_REGION,
    TextureRegion,
    textureRegionDeclarations,
    textureFits,
} from '../../render/shader/texture_region.js';

const Clutter = await utils.import_in_shell_only('gi://Clutter');
const Cogl = await utils.import_in_shell_only('gi://Cogl');
const St = await utils.import_in_shell_only('gi://St');

const DualKawaseBlurEffectClass = utils.IS_IN_PREFERENCES ? null : GObject.registerClass({
    GTypeName: 'BmsDualKawaseBlurEffect',
    Properties: PROPERTIES,
}, class DualKawaseBlurEffect extends Clutter.Effect {
    _init(params = {}) {
        super._init();
        this.downTargets = [];
        this.upTargets = [];
        this.downPipelines = [];
        this.upPipelines = [];
        this.outputPipeline = null;
        this.inputTarget = null;
        this.backdrop = null;
        this.cadence = new BlurCadence();
        this.viewOutputs = new Map();
        this.pendingRedraw = 0;
        this.fused = new FusedEffects();
        this.regions = new Map();
        this.width = 0;
        this.height = 0;
        this.logicalWidth = 0;
        this.logicalHeight = 0;
        this.x = 0;
        this.y = 0;
        this.capacityWidth = 0;
        this.capacityHeight = 0;
        this.shrinkableSince = 0;
        this.context = null;
        this.appliedSampling = null;
        this.blurValid = false;
        this.appliedOutputUniforms = null;
        this.hiddenRelease = new DelayedRelease(() => this.releaseTargets());
        this.sourceRelease = new DelayedRelease(() => this.releaseSourceTarget());
        this._unscaled_radius = null;
        this._brightness = null;
        this._opacity_factor = null;
        this.unscaled_radius = params.unscaled_radius;
        this.brightness = params.brightness;
        this.opacity_factor = params.opacity_factor;
        this.corner_radius = params.corner_radius;
        this.corners_top = params.corners_top;
        this.corners_bottom = params.corners_bottom;
        this.straight_corners = params.straight_corners;
    }

    static get default_params() {
        return DEFAULT_PARAMS;
    }

    get backdrop() {
        return this._backdrop;
    }

    set backdrop(value) {
        if (this._backdrop)
            this._backdrop.cadence = null;
        this._backdrop = value;
        if (value)
            value.cadence = this.cadence;
    }

    get unscaled_radius() {
        return this._unscaled_radius;
    }

    set unscaled_radius(value) {
        const radius = utils.clamp(value, 0, 200, DEFAULT_PARAMS.unscaled_radius);
        if (this._unscaled_radius === radius)
            return;
        this._unscaled_radius = radius;
        this.updateRelease();
        this.queue_repaint();
        this.notify('unscaled-radius');
        this.notify('radius');
    }

    get radius() {
        return this.unscaled_radius;
    }

    set radius(value) {
        this.unscaled_radius = value;
    }

    get brightness() {
        return this._brightness;
    }

    set brightness(value) {
        const brightness = utils.clamp(value, 0, 1, DEFAULT_PARAMS.brightness);
        if (this._brightness === brightness)
            return;
        this._brightness = brightness;
        if (this.outputPipeline)
            setFloat(this.outputPipeline, 'brightness', brightness);
        this.queue_repaint();
        this.notify('brightness');
    }

    get opacity_factor() {
        return this._opacity_factor;
    }

    set opacity_factor(value) {
        const opacityFactor = utils.clamp(value, 0, 1, DEFAULT_PARAMS.opacity_factor);
        if (this._opacity_factor === opacityFactor)
            return;
        this._opacity_factor = opacityFactor;
        this.updateRelease();
        if (this.outputPipeline)
            setFloat(this.outputPipeline, 'opacity_factor', opacityFactor);
        this.queue_repaint();
        this.notify('opacity-factor');
    }

    get corner_radius() {
        return this._corner_radius;
    }

    set corner_radius(value) {
        this.setCornerParam('_corner_radius', 'corner-radius', utils.clamp(value, 0, Number.MAX_SAFE_INTEGER));
    }

    get corners_top() {
        return this._corners_top;
    }

    set corners_top(value) {
        this.setCornerParam('_corners_top', 'corners-top', Boolean(value));
    }

    get corners_bottom() {
        return this._corners_bottom;
    }

    set corners_bottom(value) {
        this.setCornerParam('_corners_bottom', 'corners-bottom', Boolean(value));
    }

    get straight_corners() {
        return this._straight_corners;
    }

    set straight_corners(value) {
        this.setCornerParam('_straight_corners', 'straight-corners', Boolean(value));
    }

    setCornerParam(field, property, value) {
        if (this[field] === value)
            return;
        this[field] = value;
        this.appliedOutputUniforms = null;
        this.queue_repaint();
        this.notify(property);
    }

    roundsCorners() {
        return this.corner_radius > 0 && !this.straight_corners
            && (this.corners_top || this.corners_bottom);
    }

    setFusedEffects(effects) {
        this.fused = new FusedEffects(effects);
        this.releaseTargets();
        this.queue_repaint();
    }

    /// The capture of a dynamic surface can stand for its drawing when the blur is drawn first, which
    /// spares drawing it into a texture of its own.
    getDirectInput(actor) {
        return this.backdrop && !actor.has_clip ? this.backdrop.wholeTarget() : null;
    }

    /// The output pass cuts out the corners against the surface bounds rather than the padded area
    /// that is blurred, and dithers in the actor's own pixels.
    updateOutputUniforms(actor, outputBounds, framebuffer) {
        const surface = getEffectBounds(actor);
        const resourceScale = actor.get_resource_scale();
        const themeScale = St.ThemeContext.get_for_stage(actor.get_stage()).scale_factor;
        const radius = this.roundsCorners()
            ? Math.min(this.corner_radius * themeScale, surface.width / 2, surface.height / 2)
            : 0;
        const uniforms = [
            radius, this.corners_top, this.corners_bottom,
            this.logicalWidth, this.logicalHeight, outputBounds.x, outputBounds.y,
            surface.x - outputBounds.x, surface.y - outputBounds.y, surface.width, surface.height,
            framebuffer?.get_viewport_width(), framebuffer?.get_viewport_height(), resourceScale,
        ];
        if (this.appliedOutputUniforms?.every((value, index) => value === uniforms[index]))
            return;

        const pipeline = this.outputPipeline;
        setFloat(pipeline, 'corner_radius', radius);
        setInt(pipeline, 'corners_top', this.corners_top ? 1 : 0);
        setInt(pipeline, 'corners_bottom', this.corners_bottom ? 1 : 0);
        setFloat(pipeline, 'output_width', this.logicalWidth);
        setFloat(pipeline, 'output_height', this.logicalHeight);
        setFloat(pipeline, 'mask_x', surface.x - outputBounds.x);
        setFloat(pipeline, 'mask_y', surface.y - outputBounds.y);
        setFloat(pipeline, 'mask_width', surface.width);
        setFloat(pipeline, 'mask_height', surface.height);
        setFloat(pipeline, 'bms_origin_x', outputBounds.x);
        setFloat(pipeline, 'bms_origin_y', outputBounds.y);
        setFloat(pipeline, 'bms_resource_scale', resourceScale);
        if (framebuffer) {
            setFloat(pipeline, 'bms_viewport_width', framebuffer.get_viewport_width());
            setFloat(pipeline, 'bms_viewport_height', framebuffer.get_viewport_height());
        }
        this.appliedOutputUniforms = uniforms;
        this.outputResourceScale = resourceScale;
        this.outputThemeScale = themeScale;
    }

    ensureTargets(context, bounds, scale, passes, input) {
        const {x, y, width: logicalWidth, height: logicalHeight} = bounds;
        const width = input ? input.usedWidth : Math.max(1, Math.ceil(logicalWidth * scale));
        const height = input ? input.usedHeight : Math.max(1, Math.ceil(logicalHeight * scale));
        if (this.context !== context) {
            this.releaseTargets();
            this.capacityWidth = width;
            this.capacityHeight = height;
            this.context = context;
        } else if (!textureFits(this, width, height, this.capacityWidth, this.capacityHeight)) {
            const limit = largestViewSize();
            const capacityWidth = getTextureCapacity(width, this.capacityWidth, limit.width);
            const capacityHeight = getTextureCapacity(height, this.capacityHeight, limit.height);
            this.releaseTargets();
            this.capacityWidth = capacityWidth;
            this.capacityHeight = capacityHeight;
            this.context = context;
        }

        const targetCount = this.downTargets.length;
        const upCount = this.upTargets.length;
        const hadSource = Boolean(this.downTargets[0]);
        if (!input) {
            this.downTargets[0] ??= createRenderTarget(context, this.capacityWidth, this.capacityHeight);
            this.sourceRelease.queue();
        }
        const inputChanged = this.bindInput(input ?? this.downTargets[0]);
        for (let level = Math.max(1, this.downTargets.length); level <= passes; level++) {
            this.downTargets[level] = createRenderTarget(
                context,
                levelSize(this.capacityWidth, level),
                levelSize(this.capacityHeight, level)
            );
        }

        for (let level = Math.max(1, this.downPipelines.length); level <= passes; level++) {
            this.downPipelines[level] = this.createPass(
                level === 1 ? this.inputTarget : this.downTargets[level - 1],
                context,
                DOWNSAMPLE_DECLARATIONS,
                DOWNSAMPLE_CODE
            );
        }

        for (let level = Math.max(this.outputLevel, this.upTargets.length); level < passes; level++) {
            this.upTargets[level] = createRenderTarget(
                context,
                levelSize(this.capacityWidth, level),
                levelSize(this.capacityHeight, level)
            );
            this.upPipelines[level] = this.createPass(
                this.downTargets[level + 1],
                context,
                UPSAMPLE_DECLARATIONS,
                UPSAMPLE_CODE,
                this.downTargets[level]
            );
        }
        if (stats && this.get_actor()._bms_live_input) {
            if (!input && !hadSource)
                stats.allocate(this.capacityWidth, this.capacityHeight);
            for (let i = Math.max(1, targetCount); i <= passes; i++)
                stats.allocate(this.downTargets[i].width, this.downTargets[i].height);
            for (let i = Math.max(upCount, this.outputLevel); i < passes; i++)
                stats.allocate(this.upTargets[i].width, this.upTargets[i].height);
        }
        if (!this.outputPipeline) {
            const previous = this.directBlend ? textureRegionDeclarations('previous_region') : '';
            this.outputPipeline = this.createPass(
                this.downTargets[this.outputLevel], context,
                `${UPSAMPLE_OUTPUT_DECLARATIONS}\n${previous}\n${this.fused.declarations}`,
                upsampleOutputCode(this.fused.code, this.directBlend, this.opaqueOutput),
                this.inputTarget, true
            );
            if (this.directBlend) {
                this.outputPipeline.set_layer_texture(2, this.downTargets[passes - 1].texture);
                this.outputPipeline.set_layer_filters(2, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
                this.outputPipeline.set_layer_wrap_mode(2, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
                this.regions.get(this.outputPipeline).previous =
                    new TextureRegion(this.outputPipeline, 'previous_region');
            }
        }

        const resized = inputChanged || targetCount !== this.downTargets.length
            || this.width !== width || this.height !== height;
        if (!resized && this.logicalWidth === logicalWidth && this.logicalHeight === logicalHeight
            && this.x === x && this.y === y)
            return;

        this.blurValid = false;

        const ownTargets = [...this.downTargets, ...this.upTargets].filter(Boolean);
        if (resized) {
            this.downTargets.forEach((target, level) =>
                target && resizeRenderTarget(target, level, width, height));
            this.upTargets.forEach((target, level) =>
                resizeRenderTarget(target, level, width, height));
            this.updateRegions();
        }
        ownTargets.forEach(target => projectRenderTarget(target, bounds));
        this.width = width;
        this.height = height;
        this.logicalWidth = logicalWidth;
        this.logicalHeight = logicalHeight;
        this.x = x;
        this.y = y;
    }

    /// The first level is the capture given as input, or the actor drawn into a texture otherwise.
    bindInput(target) {
        if (this.inputTarget === target)
            return false;

        this.inputTarget = target;
        const downsample = this.downPipelines[1];
        if (downsample) {
            downsample.set_layer_texture(0, target.texture);
            setVector2(downsample, 'halfpixel', 0.5 / target.width, 0.5 / target.height);
        }
        this.outputPipeline?.set_layer_texture(1, target.texture);
        this.blurValid = false;
        return true;
    }

    updateRegions() {
        this.downPipelines.forEach((pipeline, level) =>
            this.regions.get(pipeline).source.update(
                level === 1 ? this.inputTarget : this.downTargets[level - 1]));
        this.upPipelines.forEach((pipeline, level) => {
            const regions = this.regions.get(pipeline);
            regions.source.update(this.downTargets[level + 1]);
            regions.original.update(this.downTargets[level]);
        });
        const outputRegions = this.regions.get(this.outputPipeline);
        outputRegions.source.update(this.downTargets[this.outputLevel]);
        outputRegions.previous?.update(this.downTargets[this.outputLevel - 1]);
        outputRegions.original.update(this.inputTarget);
    }

    createPass(source, context, declarations, code, original = null, outputPass = false) {
        const pipeline = createPassPipeline(context, source.texture, declarations, code);
        this.regions.set(pipeline, {
            source: new TextureRegion(pipeline, SOURCE_REGION),
            original: original ? new TextureRegion(pipeline, ORIGINAL_REGION) : null,
        });
        setVector2(pipeline, 'halfpixel', 0.5 / source.width, 0.5 / source.height);
        if (original) {
            pipeline.set_layer_texture(1, original.texture);
            pipeline.set_layer_filters(
                1,
                Cogl.PipelineFilter.LINEAR,
                Cogl.PipelineFilter.LINEAR
            );
            pipeline.set_layer_wrap_mode(1, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
            setFloat(pipeline, 'level_blend', 1);
        }
        if (outputPass) {
            this.outputOverwrite = false;
            setVector2(pipeline, 'filter_origin', 0, 0);
            setFloat(pipeline, 'brightness', this.brightness);
            setFloat(pipeline, 'opacity_factor', this.opacity_factor);
        } else {
            setOverwrite(pipeline, true);
        }
        return pipeline;
    }

    configureUpsample(pipeline, level, passes, blend) {
        const source = level === passes - 1
            ? this.downTargets[level + 1] : this.upTargets[level + 1];
        pipeline.set_layer_texture(0, source.texture);
        setFloat(pipeline, 'level_blend', level === passes - 1 ? blend : 1);
    }

    updateSampling(passes, blend) {
        if (this.appliedSampling?.passes === passes
            && this.appliedSampling.blend === blend)
            return;

        for (let level = passes - 1; level >= this.outputLevel; level--)
            this.configureUpsample(this.upPipelines[level], level, passes, blend);
        this.configureUpsample(this.outputPipeline, this.outputLevel - 1, passes, blend);
        this.appliedSampling = { passes, blend };
        this.blurValid = false;
    }

    get_input_bounds(bounds) {
        const actor = this.get_actor();
        if (!actor.has_clip || this.opacity_factor === 0 || this.unscaled_radius === 0)
            return bounds;

        const scale = actor.get_resource_scale();
        const themeScale = St.ThemeContext.get_for_stage(actor.get_stage()).scale_factor;
        const { passes } = getKawaseConfiguration(this.unscaled_radius * themeScale * scale);
        return getKawaseInputBounds(bounds, actor.width, actor.height, scale, passes);
    }

    // A deferred direct capture already checked the geometry, revision and
    // deadline. Its cached output still depends on the actor and fused effects.
    canReuseOutput(actor, input, bounds, radius, themeScale) {
        const target = this.outputTarget;
        return target && cacheOutput && limited && mode === 'asymmetric'
            && this.cadence.partialPasses && this.blurValid && this.appliedOutputUniforms
            && input && input === this.inputTarget && input.usedWidth === this.width && input.usedHeight === this.height
            && bounds.width === this.logicalWidth && bounds.height === this.logicalHeight
            && bounds.x === this.x && bounds.y === this.y && radius === this.cachedRadius
            && this.outputThemeScale === themeScale && this.outputResourceScale === actor.get_resource_scale()
            && target.opacity === actor.get_paint_opacity() && target.brightness === this.brightness
            && target.factor === this.opacity_factor && this.fused.isCurrent(this.outputPipeline);
    }

    queueFinalRedraw(now) {
        if (this.pendingRedraw)
            return;
        // Give regular frames a chance to consume the last change first.
        const delay = Math.ceil((this.cadence.deadline - now) / 1000) + 10;
        this.pendingRedraw = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this.pendingRedraw = 0;
            const surface = this.backdrop?.get_actor();
            if (surface?.mapped) {
                const clip = this.backdrop.target?.pendingDamage?.clip;
                if (clip)
                    surface.queue_redraw_with_clip(clip);
                else
                    surface.queue_redraw();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    vfunc_paint_node(node, paintContext, flags) {
        const actor = this.get_actor();
        const bounds = getEffectBounds(actor, this);
        if (bounds.width <= 0 || bounds.height <= 0)
            return;
        const unchanged = this.opacity_factor === 0
            || (this.unscaled_radius === 0 && this.brightness === 1);
        if (unchanged && !this.roundsCorners() && this.fused.effects.length === 0) {
            node.add_child(new Clutter.ActorNode(actor, -1));
            this.blurValid = false;
            return;
        }

        const framebuffer = get_view_framebuffer(paintContext);
        const context = framebuffer ? framebuffer.get_context() : this.context;
        if (!context) {
            node.add_child(new Clutter.ActorNode(actor, -1));
            return;
        }
        const input = this.getDirectInput(actor);
        const scale = input ? input.usedWidth / actor.width : actor.get_resource_scale();
        const themeScale = St.ThemeContext.get_for_stage(actor.get_stage()).scale_factor;
        const radius = this.unscaled_radius * themeScale * scale;
        if (this.backdrop?.deferred && framebuffer && context === this.context
            && this.canReuseOutput(actor, input, bounds, radius, themeScale)) {
            this.queueFinalRedraw(this.backdrop.target.lastUsed);
            if (stats) {
                stats.paint(this, false, this.appliedSampling.passes, this.appliedSampling.blend, input, 'throttled');
                stats.cachedOutputs++;
                stats.fastOutputs++;
            }
            this.paintOutput(node, bounds, this.outputTarget);
            return;
        }
        const inputBounds = this.get_input_bounds(bounds);
        if (inputBounds.width <= 0 || inputBounds.height <= 0)
            return;
        const dynamic = actor._bms_live_input;
        const variant = dynamic ? mode : 'original';
        const { passes, blend } = getKawaseConfiguration(radius);
        const { outputLevel, directBlend } = reconstruction(variant, passes);
        const opaque = variant !== 'original' && this.opacity_factor === 1 && passes > 1;
        if (this.outputLevel !== outputLevel || this.directBlend !== directBlend || this.opaqueOutput !== opaque) {
            this.releaseTargets();
            this.outputLevel = outputLevel;
            this.directBlend = directBlend;
            this.opaqueOutput = opaque;
        }
        const views = dynamic && framebuffer && limited && cacheOutput && this.backdrop?.sharedViews;
        if (views && !actor.has_clip && !actor.is_in_clone_paint() && this.opacity_factor > 0
            && this.unscaled_radius > 0 && inputBounds.x === 0 && inputBounds.y === 0
            && inputBounds.width === actor.width && inputBounds.height === actor.height) {
            const compact = this.compactLayout(views, inputBounds, scale, passes);
            this.ensureTargets(context, compact?.local ?? inputBounds, scale, passes, null);
            this.updateSampling(passes, blend);
            this.drawView(node, actor, inputBounds, passes, blend, views, compact, themeScale);
            return;
        }
        if (this.sharedLayout?.compact)
            this.releaseTargets();
        this.sharedLayout = null;
        this.ensureTargets(context, inputBounds, scale, passes, input);
        this.updateSampling(passes, blend);
        if (this.viewOutputs.size) {
            this.clearViewOutputs();
            this.blurValid = false;
        }

        // outside of a stage view, like in a screencast, the blur from the last view paint is reused
        const refreshes_input = framebuffer !== null
            && (actor._bms_live_input || flags & Clutter.EffectPaintFlags.ACTOR_DIRTY);
        let refresh = !this.blurValid || refreshes_input;
        let reason;
        let damage = null;
        if (dynamic && framebuffer && this.backdrop?.reusableCapture && (limited || variant !== 'original')) {
            const now = this.backdrop.target.lastUsed;
            if (input && this.blurValid && this.cadence.revision + 1 === this.backdrop.revision
                && this.cadence.partialPasses === passes && this.cadence.outputLevel === outputLevel)
                damage = this.backdrop.damage;
            reason = this.cadence.decide(this.backdrop, this.blurValid, limited, now);
            refresh = reason === 'refresh';
            if (reason === 'throttled')
                this.queueFinalRedraw(now);
        } else if (refresh) {
            this.cadence.reset();
        }
        if (dynamic && stats)
            stats.paint(this, refresh, passes, blend, input, reason, damage);
        if (refresh) {
            this.cancelRedraw();
            this.addBlurPasses(node, actor, inputBounds, passes, blend, input, damage);
            // a clone blurs its own capture, which can't stand for the actor in a later paint
            this.blurValid = !actor.is_in_clone_paint();
        }

        const cache = cacheOutput && dynamic && framebuffer && this.backdrop?.reusableCapture
            && this.blurValid && this.unscaled_radius > 0 && this.opacity_factor > 0;
        this.drawOutput(node, actor, inputBounds, framebuffer, refresh, cache, damage?.output);
        this.cachedRadius = radius;
        this.cadence.partialPasses = cache && input && this.outputTarget && variant === 'asymmetric'
            && this.unscaled_radius > 0 ? passes : 0;
        this.cadence.outputLevel = outputLevel;
    }

    clearViewOutputs() {
        for (const state of this.viewOutputs.values()) {
            if (state.timer)
                GLib.Source.remove(state.timer);
        }
        this.viewOutputs.clear();
    }

    compactLayout(views, bounds, scale, passes) {
        const layout = this.sharedLayout;
        const now = this.backdrop.target.lastUsed;
        if (!matchesViewLayout(layout, views, bounds, scale, passes)) {
            // Avoid reallocating the shared pyramid while crossing a seam.
            if (layout?.compact)
                this.releaseTargets();
            this.sharedLayout = {
                width: bounds.width, height: bounds.height, scale, passes,
                views: views.map(v => ({ identity: v.identity, ...v.geometry })),
                ready: now + 500000,
            };
            return null;
        }
        if (now < layout.ready)
            return null;
        if (layout.compact === undefined) {
            layout.compact = compactViews(views, bounds, scale, passes);
            if (layout.compact)
                this.releaseTargets();
        }
        return layout.compact;
    }

    // Filter the joined backdrop so taps can cross the seam. Only store the
    // visible part of the final pass, at this view's physical resolution.
    drawView(node, actor, bounds, passes, blend, views, compact, themeScale) {
        const backdrop = this.backdrop;
        const capture = backdrop.target;
        const filter = compact?.filters.get(capture.identity);
        const { copyWidth, copyHeight } = capture.geometry;
        const layout = this.sharedLayout;
        const stable = layout.compact !== undefined;
        if (this.viewOutputs.size !== views.length
            || (this.outputLayout !== layout && views.some(t => !this.viewOutputs.has(t.identity)))) {
            this.clearViewOutputs();
            this.cancelRedraw();
            this.cadence.reset();
            this.outputTarget = null;
            for (const view of views)
                this.viewOutputs.set(view.identity, { cadence: new BlurCadence() });
        }
        this.outputLayout = layout;
        const state = this.viewOutputs.get(capture.identity);
        if (state.target?.width !== copyWidth || state.target?.height !== copyHeight) {
            state.target = createRenderTarget(this.context, copyWidth, copyHeight);
            resizeRenderTarget(state.target, 0, copyWidth, copyHeight);
            state.target.layerPipeline.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
            state.target.layerPipeline.set_layer_filters(0, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
            state.layout = null;
            stats?.allocate(copyWidth, copyHeight);
        }
        const { target, cadence } = state;
        if (state.layout !== layout) {
            state.layout = layout;
            state.slice = viewSlice(capture.geometry, bounds);
            state.clip = filter ? null : viewFilterBounds(state.slice, bounds, this.width, this.height, passes);
            projectRenderTarget(target, state.slice);
            state.pipeline = null;
            cadence.reset();
        }
        const slice = state.slice;
        // The shared pipeline only needs the surface mask. Each stable view
        // keeps its own viewport, filter origin and opacity across paints.
        if (!stable || !this.appliedOutputUniforms || this.uniformLayout !== layout
            || this.outputThemeScale !== themeScale) {
            this.updateOutputUniforms(actor, bounds, stable ? null : target.framebuffer);
            this.uniformLayout = stable ? layout : null;
        }
        if (this.fused.upload(this.outputPipeline)) {
            for (const other of this.viewOutputs.values()) {
                other.pipeline = null;
                other.cadence.reset();
            }
        }
        const opacity = actor.get_paint_opacity();
        const valid = this.blurValid && state.sampling === this.appliedSampling
            && state.opacity === opacity && state.brightness === this.brightness && state.factor === this.opacity_factor
            && (stable ? state.pipeline && state.uniforms === this.appliedOutputUniforms
                : state.uniforms?.every((v, i) => v === this.appliedOutputUniforms[i]));
        const now = capture.lastUsed;
        const reason = cadence.decide(backdrop, valid, true, now, capture.identity);
        const refresh = reason === 'refresh';
        const clip = refresh ? state.clip : null;
        stats?.paint(this, refresh, passes, blend, null, reason, null, clip, filter ? bounds : null);
        if (refresh) {
            if (state.timer)
                GLib.Source.remove(state.timer);
            state.timer = 0;
            state.uniforms = this.appliedOutputUniforms;
            state.sampling = this.appliedSampling;
            state.opacity = opacity;
            state.brightness = this.brightness;
            state.factor = this.opacity_factor;
            if (filter && this.downTargets[0].filter !== filter) {
                projectRenderTarget(this.downTargets[0], filter);
                this.downTargets[0].filter = filter;
            }
            if (stable && !valid) {
                state.pipeline = this.outputPipeline.copy();
                setFloat(state.pipeline, 'bms_viewport_width', copyWidth);
                setFloat(state.pipeline, 'bms_viewport_height', copyHeight);
                if (filter)
                    setVector2(state.pipeline, 'filter_origin', filter.x, filter.y);
                setPaintOpacity(state.pipeline, opacity / 255);
            } else if (!stable) {
                setPaintOpacity(this.outputPipeline, opacity / 255);
            }
            this.addBlurPasses(node, actor, compact?.local ?? bounds,
                passes, blend, null, null, clip);
            this.blurValid = true;
            addPassNode(node, target, state.pipeline ?? this.outputPipeline,
                filter ?? bounds, 'BmsDualKawase view cache');
            if (stats) {
                stats.cacheWrites++;
                stats.fullCachePx += copyWidth * copyHeight;
                stats.cachePx += copyWidth * copyHeight;
            }
        } else {
            if (stats)
                stats.cachedOutputs++;
            if (reason === 'throttled' && !state.timer) {
                const delay = Math.ceil((cadence.deadline - now) / 1000) + 10;
                state.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
                    state.timer = 0;
                    backdrop.get_actor()?.queue_redraw();
                    return GLib.SOURCE_REMOVE;
                });
            }
        }
        const output = new Clutter.PipelineNode(target.layerPipeline);
        addRectangle(output, slice.x, slice.y, slice.width, slice.height);
        node.add_child(output);
    }

    drawOutput(node, actor, inputBounds, framebuffer, refresh, cache, rect) {
        const now = this.backdrop?.target?.lastUsed;
        if (!cache || (this.outputTarget && !outputCacheFits(this.outputTarget, this.width, this.height, now)))
            this.outputTarget = null;
        // Wait for a stable size instead of allocating a full-resolution
        // texture for every intermediate size during a window resize.
        if (cache && !this.outputTarget && this.width === this.lastWidth && this.height === this.lastHeight) {
            this.outputTarget = createRenderTarget(this.context, this.width, this.height);
            resizeRenderTarget(this.outputTarget, 0, this.width, this.height);
            this.outputTarget.layerPipeline.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
            this.outputTarget.layerPipeline.set_layer_filters(0, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
            stats?.allocate(this.width, this.height);
        }
        this.lastWidth = this.width;
        this.lastHeight = this.height;

        const target = this.outputTarget;
        if (this.outputOverwrite !== Boolean(target)) {
            this.outputOverwrite = Boolean(target);
            setOverwrite(this.outputPipeline, this.outputOverwrite);
        }
        const resized = target && (target.usedWidth !== this.width || target.usedHeight !== this.height);
        const cropped = target && (target.width !== this.width || target.height !== this.height);
        if (resized) {
            resizeRenderTarget(target, 0, this.width, this.height);
            target.resizedAt = now;
            // Clamp bilinear taps to the last valid texel of the smaller viewport.
            if (cropped) {
                if (!target.cropPipeline) {
                    target.cropPipeline = createPassPipeline(this.context, target.texture,
                        SURFACE_SAMPLING_SOURCE,
                        'cogl_color_out = bms_texture2D(cogl_sampler0, cogl_tex_coord_in[0].xy);');
                    target.cropRegion = new TextureRegion(target.cropPipeline, SURFACE_TEXTURE_REGION);
                }
                target.cropRegion.update(target);
            }
            if (stats)
                stats.cacheResizes++;
        }
        const previous = this.appliedOutputUniforms;
        this.updateOutputUniforms(actor, inputBounds, target?.framebuffer ?? framebuffer);
        const fusedChanged = this.fused.upload(this.outputPipeline);
        const opacity = actor.get_paint_opacity();
        setPaintOpacity(this.outputPipeline, opacity / 255);
        if (target) {
            const changed = resized || fusedChanged || previous !== this.appliedOutputUniforms
                || target.opacity !== opacity || target.brightness !== this.brightness
                || target.factor !== this.opacity_factor;
            if (refresh || changed) {
                if (changed)
                    rect = null;
                target.opacity = opacity;
                target.brightness = this.brightness;
                target.factor = this.opacity_factor;
                projectRenderTarget(target, inputBounds);
                addPassNode(node, target, this.outputPipeline, inputBounds, 'BmsDualKawase cache', rect);
                if (stats) {
                    stats.cacheWrites++;
                    stats.fullCachePx += this.width * this.height;
                    stats.cachePx += rect ? rect.width * rect.height : this.width * this.height;
                }
            } else if (stats) {
                stats.cachedOutputs++;
            }
        }
        this.paintOutput(node, inputBounds, target);
    }

    paintOutput(node, inputBounds, target) {
        const cropped = target && (target.width !== this.width || target.height !== this.height);
        const outputNode = new Clutter.PipelineNode(cropped
            ? target.cropPipeline : target?.layerPipeline ?? this.outputPipeline);
        outputNode.set_name('BmsDualKawase output');
        addRectangle(outputNode, inputBounds.x, inputBounds.y, inputBounds.width, inputBounds.height);
        node.add_child(outputNode);
    }

    addBlurPasses(node, actor, bounds, passes, blend, input, damage, clip = null) {
        if (!input) {
            const actorLayer = Clutter.LayerNode.new_to_framebuffer(
                this.downTargets[0].framebuffer,
                this.downTargets[0].layerPipeline
            );
            actorLayer.set_name('BmsDualKawase source');
            clipLayer(actorLayer, clip).add_child(new Clutter.ActorNode(actor, 255));
            node.add_child(actorLayer);
        }

        for (let level = 1; level <= passes; level++) {
            if (passes === 1 && blend === 0)
                break;
            addPassNode(
                node,
                this.downTargets[level],
                this.downPipelines[level],
                bounds,
                `BmsDualKawase downsample ${level}`,
                damage?.down[level], clip
            );
        }

        for (let level = passes - 1; level >= this.outputLevel; level--) {
            addPassNode(
                node,
                this.upTargets[level],
                this.upPipelines[level],
                bounds,
                `BmsDualKawase upsample ${level}`,
                damage?.up[level], clip
            );
        }
    }

    cancelRedraw() {
        if (this.pendingRedraw)
            GLib.Source.remove(this.pendingRedraw);
        this.pendingRedraw = 0;
    }

    releaseTargets() {
        this.cancelRedraw();
        this.clearViewOutputs();
        this.cadence.reset();
        this.outputTarget = null;
        this.lastWidth = 0;
        this.lastHeight = 0;
        this.downTargets = [];
        this.upTargets = [];
        this.downPipelines = [];
        this.upPipelines = [];
        this.outputPipeline = null;
        this.inputTarget = null;
        this.regions.clear();
        this.width = 0;
        this.height = 0;
        this.logicalWidth = 0;
        this.logicalHeight = 0;
        this.capacityWidth = 0;
        this.capacityHeight = 0;
        this.shrinkableSince = 0;
        this.context = null;
        this.appliedSampling = null;
        this.appliedOutputUniforms = null;
        this.blurValid = false;
    }

    /// Kept while the surface switches between being drawn from its capture and from its own
    /// texture, like when another extension copies a part of it every frame.
    releaseSourceTarget() {
        if (this.inputTarget !== this.downTargets[0])
            this.downTargets[0] = null;
    }

    updateRelease() {
        if (this._unscaled_radius === 0 || this._opacity_factor === 0)
            this.hiddenRelease.queue();
        else
            this.hiddenRelease.cancel();
    }

    vfunc_set_actor(actor) {
        if (!actor) {
            this.hiddenRelease.cancel();
            this.sourceRelease.cancel();
            this.releaseTargets();
        }
        super.vfunc_set_actor(actor);
    }
});

export const DualKawaseBlurEffect = utils.IS_IN_PREFERENCES
    ? { default_params: DEFAULT_PARAMS }
    : DualKawaseBlurEffectClass;
