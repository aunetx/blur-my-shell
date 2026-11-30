import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as uniforms from '../render/shader/uniforms.js';
import * as utils from '../conveniences/utils.js';

/// A `Pipeline` object is a handy way to manage the effects attached to an actor. It only manages
/// one actor at a time (so blurring multiple widgets will need multiple `Pipeline`), and is
/// linked to a `pipeline_id` that has been (hopefully) defined in the settings.
///
/// It communicates with the settings through the `PipelinesManager` object, and receives different
/// signals (with `pipeline_id` being an unique string):
/// - `'pipeline_id'::pipeline-updated`, handing a new pipeline descriptor object, when the pipeline
///   has been changed enough that it needs to rebuild the effects configuration
/// - `'pipeline_id'::pipeline-destroyed`, when the pipeline has been destroyed; thus making the
///   `Pipeline` change its id to `pipeline_default`
///
/// And each effect, with an unique `id`, is connected to the `PipelinesManager` for the signals:
/// - `'pipeline_id'::effect-'id'-key-removed`, handing the key that was removed
/// - `'pipeline_id'::effect-'id'-key-updated`, handing the key that was changed and its new value
/// - `'pipeline_id'::effect-'id'-key-added`, handing the key that was added and its value
export const Pipeline = class Pipeline {
    constructor(effects_manager, pipelines_manager, pipeline_id, actor = null, options = {}) {
        this.effects_manager = effects_manager;
        this.pipelines_manager = pipelines_manager;
        this.effects = [];
        this.on_effect_updated = options.on_effect_updated ?? (() => {});
        this.blur_input = options.blur_input ?? null;
        this.actor = null;
        this.actor_destroy_id = null;
        this.child_added_id = null;
        this.child_added_actor = null;
        this._pipeline_changed_id = null;
        this._pipeline_destroyed_id = null;
        this.set_pipeline_id(pipeline_id, options.inline_effects);
        this.attach_pipeline_to_actor(actor);
    }

    /// Create a background linked to the monitor with index `monitor_index`, with a
    /// `BackgroundManager` that is appended to the list `background_managers`. The background actor
    /// will be given the name `widget_name` and inserted into the given `background_group`.
    /// If `use_absolute_position` is false, then the position used is at (0,0); useful when the
    /// positioning is relative.
    /// Note: exposed to public API.
    create_background_with_effects(
        monitor_index,
        background_managers,
        background_group,
        widget_name,
        use_absolute_position = true
    ) {
        let monitor = Main.layoutManager.monitors[monitor_index];

        this.remove_pipeline_from_actor();

        // render a wallpaper copy to prevent partial painting of the blur input
        // normally only the damaged area is painted
        // an unmapped source would drop the redraws of live wallpapers
        const source = new St.Widget({
            name: `${widget_name}-source`,
            opacity: 0,
        });
        const actor = new St.Widget({
            name: widget_name,
            x: use_absolute_position ? monitor.x : 0,
            y: use_absolute_position ? monitor.y : 0,
            width: monitor.width,
            height: monitor.height
        });
        source.add_constraint(new Clutter.BindConstraint({
            source: actor,
            coordinate: Clutter.BindCoordinate.SIZE,
        }));
        actor.add_child(source);
        const clone = new Clutter.Clone({
            source,
        });
        clone.add_constraint(new Clutter.BindConstraint({
            source: actor,
            coordinate: Clutter.BindCoordinate.SIZE,
        }));
        actor.add_child(clone);
        this.actor = actor;
        if (this.pipeline_id)
            this.attach_pipeline_to_actor(actor);

        const bg_manager = new Background.BackgroundManager({
            container: source,
            monitorIndex: monitor_index,
            controlPosition: false,
        });
        bg_manager._bms_pipeline = this;

        // 'controlPosition: false' skips BackgroundManager's default layout pass, which also disables
        // sibling re-ordering.
        // Without it, new actors render on top while loading, causing a solid color flash through
        // on the surface.
        this.child_added_actor = source;
        this.child_added_id = source.connect(
            'child-added', (container, child) => {
                if (child instanceof Meta.BackgroundActor)
                    container.set_child_below_sibling(child, null);
            }
        );

        background_group.insert_child_at_index(actor, 0);
        background_managers.push(bg_manager);
        return actor;
    }

    /// Set the pipeline id, correctly connecting the `Pipeline` object to listen the pipelines
    /// manager for pipeline-wide changes. This does not update the effects in consequence, call
    /// `change_pipeline_to` instead if you want to reconstruct the effects too.
    set_pipeline_id(pipeline_id, inline_effects = null) {
        this.remove_connections();
        this.inline_effects = inline_effects;
        if (inline_effects) {
            this.pipeline_id = null;
            return;
        }

        // the pipeline may have been deleted while still being referenced
        if (!Object.hasOwn(this.pipelines_manager.pipelines, pipeline_id)) {
            this._warn(`pipeline "${pipeline_id}" not found, using "pipeline_default"`);
            pipeline_id = 'pipeline_default';
        }
        this.pipeline_id = pipeline_id;

        this._pipeline_changed_id = this.pipelines_manager.connect(
            this.pipeline_id + '::pipeline-updated',
            (_, new_pipeline) => this.update_effects_from_pipeline(new_pipeline)
        );
        this._pipeline_destroyed_id = this.pipelines_manager.connect(
            this.pipeline_id + '::pipeline-destroyed',
            _ => this.change_pipeline_to("pipeline_default")
        );
    }

    /// Disconnect the signals for the pipeline changes. Please note that the signals related to the
    /// effects are stored with them and removed with `remove_all_effects`.
    remove_connections() {
        if (this._pipeline_changed_id)
            this.pipelines_manager.disconnect(this._pipeline_changed_id);
        if (this._pipeline_destroyed_id)
            this.pipelines_manager.disconnect(this._pipeline_destroyed_id);
        this._pipeline_changed_id = null;
        this._pipeline_destroyed_id = null;
    }

    /// Attach a Pipeline object with `pipeline_id` already set to an actor.
    attach_pipeline_to_actor(actor) {
        if (!actor) {
            this.remove_pipeline_from_actor();
            return;
        }

        if (this.actor !== actor)
            this.disconnect_child_added();
        this.disconnect_actor_destroy();
        this.actor = actor;

        this.actor_destroy_id = this.actor.connect(
            "destroy", () => this.remove_pipeline_from_actor()
        );

        const definition = this.inline_effects
            ? { effects: this.inline_effects }
            : this.pipelines_manager.pipelines[this.pipeline_id];
        this.update_effects_from_pipeline(definition);
    }

    remove_pipeline_from_actor() {
        this.remove_all_effects();
        this.disconnect_actor_destroy();
        this.disconnect_child_added();
        this.actor = null;
    }

    disconnect_actor_destroy() {
        if (this.actor_destroy_id)
            this.actor.disconnect(this.actor_destroy_id);
        this.actor_destroy_id = null;
    }

    disconnect_child_added() {
        if (this.child_added_actor && this.child_added_id)
            this.child_added_actor.disconnect(this.child_added_id);
        this.child_added_id = null;
        this.child_added_actor = null;
    }

    /// Update the effects from the given pipeline object, the hard way.
    update_effects_from_pipeline(pipeline) {
        this.remove_all_effects();

        if (!this.actor)
            return;

        pipeline.effects.forEach(effect => {
            if (effect.type === 'pixelize')
                this.build_pixelize_effect(effect);
            else if (effect.type === 'refraction')
                this.build_refraction_effect(effect);
            else if (Object.hasOwn(this.effects_manager.PIPELINE_EFFECTS, effect.type))
                this.build_effect(effect);
            else
                this._warn(`could not add effect to actor, effect "${effect.type}" not found`);
        });
        this.effects.reverse();

        this.effects.forEach(effect => {
            this.actor.add_effect(effect);
            uniforms.mark_dirty(effect);
        });
        this.link_blur();
    }

    /// The blur reads the backdrop given as input directly when it is drawn first, and draws the
    /// per-pixel effects that follow it in its own last pass.
    link_blur() {
        const blur = this.blur_effect;
        if (!blur)
            return;

        const index = this.effects.indexOf(blur);
        if (index === this.effects.length - 1)
            blur.backdrop = this.blur_input;

        const fused = [];
        for (const effect of this.effects.slice(0, index).reverse()) {
            if (!effect.constructor.fused_pass)
                break;
            fused.push(effect);
        }
        fused.forEach(effect => effect.setFusedInto(blur));
        blur.setFusedEffects(fused);
    }

    get blur_effect() {
        return this.effects.find(effect => effect._bms_effect_type === 'dual_kawase_blur');
    }

    /// The blur drawing every effect after it, which can then cut out the corners as well.
    get final_pass_effect() {
        const blur = this.blur_effect;
        return blur && this.effects.indexOf(blur) === blur.fused.effects.length ? blur : null;
    }

    build_pixelize_effect(effect_infos) {
        const params = this.get_effect_params(effect_infos);

        const downscale = this.effects_manager.new_downscale_effect({
            divider: params.factor,
            downsampling_mode: params.downsampling_mode,
            opacity_factor: params.opacity_factor,
        });
        const upscale = this.effects_manager.new_upscale_effect({
            factor: params.factor,
            opacity_factor: params.opacity_factor,
        });

        this.setup_effect(downscale, effect_infos, params, 'downscale');
        this.setup_effect(upscale, effect_infos, params, 'upscale');
    }

    build_refraction_effect(effect_infos) {
        const params = this.get_effect_params(effect_infos);
        const blurRadius = this.get_refraction_blur_radius(params.blur_radius);

        const blur = this.effects_manager.new_dual_kawase_blur_effect({
            unscaled_radius: blurRadius,
            brightness: 1,
        });
        this.setup_effect(blur, effect_infos, params, 'refraction-blur');

        const effect = this.effects_manager.new_refraction_effect(params);
        this.setup_effect(effect, effect_infos, params);
    }

    /// Given an `effect_infos` object containing the effect type, id and params, build an effect
    /// and append it to the effects list
    build_effect(effect_infos) {
        const effect_params = this.get_effect_params(effect_infos);
        const effect = this.effects_manager['new_' + effect_infos.type + '_effect'](effect_params);
        this.setup_effect(effect, effect_infos, effect_params);
    }

    setup_effect(effect, effect_infos, effect_params, pixelize_role = null) {
        effect._bms_effect_type = effect_infos.type;
        effect._bms_effect_id = effect_infos.id;
        effect._bms_effect_params = effect_params;
        effect._bms_pixelize_role = pixelize_role;
        this.effects.push(effect);

        if (this.inline_effects)
            return;

        effect._effect_key_removed_id = this.pipelines_manager.connect(
            this.pipeline_id + '::effect-' + effect_infos.id + '-key-removed', (_, key) => {
                if (!this.is_effect_param_supported(effect, key))
                    return;
                const default_value = this.get_effect_default_param(effect, key);
                effect._bms_effect_params[key] = default_value;
                this.set_effect_param(effect, key, default_value);
                this.on_effect_updated();
            }
        );
        effect._effect_key_updated_id = this.pipelines_manager.connect(
            this.pipeline_id + '::effect-' + effect_infos.id + '-key-updated', (_, key, value) => {
                if (!this.is_effect_param_supported(effect, key))
                    return;
                effect._bms_effect_params[key] = value;
                this.set_effect_param(effect, key, value);
                this.on_effect_updated();
            }
        );
        effect._effect_key_added_id = this.pipelines_manager.connect(
            this.pipeline_id + '::effect-' + effect_infos.id + '-key-added', (_, key, value) => {
                if (!this.is_effect_param_supported(effect, key))
                    return;
                effect._bms_effect_params[key] = value;
                this.set_effect_param(effect, key, value);
                this.on_effect_updated();
            }
        );
    }

    get_effect_params(effect_infos) {
        const defaults = this.get_default_params(effect_infos.type);
        const params = Object.fromEntries(
            Object.entries(effect_infos.params).filter(
                ([key]) => Object.hasOwn(defaults, key)
            )
        );
        return {
            ...defaults,
            ...params,
        };
    }

    get_default_params(effect_type) {
        return this.effects_manager.SUPPORTED_EFFECTS[effect_type].class.default_params;
    }

    update_effect_params(effect, params) {
        for (const [key, value] of Object.entries(params)) {
            effect._bms_effect_params[key] = value;
            this.set_effect_param(effect, key, value);
        }
        this.on_effect_updated();
    }

    get_effect_default_param(effect, key) {
        return this.get_default_params(effect._bms_effect_type)[key];
    }

    set_effect_param(effect, key, value) {
        if (effect._bms_pixelize_role === 'refraction-blur') {
            if (key === 'blur_radius')
                effect.unscaled_radius = this.get_refraction_blur_radius(value);
            else if (key === 'opacity_factor' && 'opacity_factor' in effect)
                effect.opacity_factor = value;
            return;
        }

        if (effect._bms_effect_type !== 'pixelize') {
            effect[key] = value;
            return;
        }

        if (key === 'factor') {
            if (effect._bms_pixelize_role === 'downscale')
                effect.divider = value;
            else if (effect._bms_pixelize_role === 'upscale')
                effect.factor = value;
            return;
        }

        if (key === 'downsampling_mode') {
            if (effect._bms_pixelize_role === 'downscale')
                effect.downsampling_mode = value;
            return;
        }

        if (key in effect)
            effect[key] = value;
    }

    is_effect_param_supported(effect, key) {
        return Object.hasOwn(this.get_default_params(effect._bms_effect_type), key);
    }

    get_refraction_blur_radius(value) {
        const refractionClass = this.effects_manager.SUPPORTED_EFFECTS.refraction.class;
        return utils.clamp(
            value,
            0,
            refractionClass.max_blur_radius,
            refractionClass.default_params.blur_radius
        );
    }

    /// Remove every effect from the actor it is attached to. Please note that they are not
    /// destroyed, but rather stored (thanks to the `EffectManager` class) to be reused later.
    remove_all_effects() {
        this.effects.forEach(effect => this.release_effect(effect));
        this.effects = [];
    }

    release_effect(effect) {
        if (effect._bms_effect_type === 'dual_kawase_blur') {
            effect.backdrop = null;
            effect.setFusedEffects([]);
        } else if (effect.fusedInto) {
            effect.setFusedInto(null);
        }
        this.effects_manager.remove(effect);
        [
            effect._effect_key_removed_id,
            effect._effect_key_updated_id,
            effect._effect_key_added_id
        ].filter(Boolean).forEach(id => this.pipelines_manager.disconnect(id));
        delete effect._effect_key_removed_id;
        delete effect._effect_key_updated_id;
        delete effect._effect_key_added_id;
        delete effect._bms_effect_type;
        delete effect._bms_effect_id;
        delete effect._bms_effect_params;
        delete effect._bms_pixelize_role;
    }

    /// Change the pipeline id, and update the effects according to this change.
    /// Note: exposed to public API.
    change_pipeline_to(pipeline_id, inline_effects = null) {
        this.set_pipeline_id(pipeline_id, inline_effects);
        this.attach_pipeline_to_actor(this.actor);
    }

    /// Resets the `Pipeline` object to a sane state, removing every effect and signal.
    /// Note: exposed to public API.
    destroy() {
        this.remove_connections();
        this.remove_pipeline_from_actor();
        this.pipeline_id = null;
        this.inline_effects = null;
    }

    _warn(str) {
        console.warn(`[Blur my Shell > pipeline]     ${str}`);
    }
};
