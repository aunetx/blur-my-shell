import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { ModalDialog } from 'resource:///org/gnome/shell/ui/modalDialog.js';

import { Connections } from '../../conveniences/connections.js';
import { DynamicPipeline } from '../../render/dynamic_surface.js';
import { getBackdropSibling } from './surface/stack.js';

const BACKDROP_NAME = 'bms-dialog-backdrop';

/// The full-screen blur paints before the dialog's own blur so it cannot sample the dialog surface.
export class DialogBackdrops {
    constructor(settings, effects_manager) {
        this.settings = settings;
        this.effects_manager = effects_manager;
        this.connections = new Connections();
        this.backdrops = new Map();
    }

    enable() {
        this.simple_effects = [{
            id: 'dialog-backdrop-blur',
            type: 'dual_kawase_blur',
            params: this.get_simple_params(),
        }];
        const group = Main.layoutManager.modalDialogGroup;
        group.get_children().forEach(dialog => this.track(dialog));
        this.connections.connect(group, 'child-added', (_, dialog) => this.track(dialog));
        this.connections.connect(group, 'child-removed', (_, dialog) => {
            if (dialog instanceof ModalDialog) {
                this.connections.disconnect_all_for(dialog);
                this.remove_backdrop(dialog);
            }
        });
        this.connections.connect(
            global.blur_my_shell._pipelines_manager,
            'pipeline-list-changed',
            () => this.update_pipeline()
        );
    }

    /// A dialog joins its group before it creates its dimming, so it is blurred once it is shown.
    track(dialog) {
        if (!(dialog instanceof ModalDialog))
            return;

        if (dialog.visible)
            this.blur_behind(dialog);
        else
            this.connections.connect(dialog, 'notify::visible', () => this.blur_behind(dialog));
        this.connections.connect(dialog, 'destroy', () => this.remove_backdrop(dialog));
    }

    blur_behind(dialog) {
        if (!dialog.visible || !dialog._lightbox || this.backdrops.has(dialog))
            return;

        const pipeline_id = this.get_pipeline_id();
        const pipeline = new DynamicPipeline(
            this.effects_manager,
            global.blur_my_shell._pipelines_manager,
            pipeline_id,
            { inline_effects: pipeline_id === null ? this.simple_effects : null }
        );
        const actor = pipeline.create_actor(BACKDROP_NAME);
        // shell binds the modal itself to the stage
        // using the same source avoids a layout dependency between siblings in the dialog group's BinLayout
        actor.add_constraint(new Clutter.BindConstraint({
            source: global.stage,
            coordinate: Clutter.BindCoordinate.ALL,
        }));
        const bindings = ['visible', 'opacity'].map(property =>
            dialog.bind_property(property, actor, property, GObject.BindingFlags.SYNC_CREATE));
        dialog.get_parent().insert_child_below(actor, getBackdropSibling(dialog));
        pipeline.attach_pipeline();
        this.backdrops.set(dialog, { pipeline, actor, bindings });
    }

    get_pipeline_id() {
        const popup = this.settings.popup;
        if (popup.DIALOG_BACKDROP_MODE === 0)
            return null;

        const pipeline_id = popup.PIPELINE_DIALOG_BACKDROP;
        const pipelines = global.blur_my_shell._pipelines_manager.pipelines;
        return Object.hasOwn(pipelines, pipeline_id) ? pipeline_id : 'pipeline_default';
    }

    get_simple_params() {
        return {
            unscaled_radius: this.settings.popup.DIALOG_BACKDROP_RADIUS,
            brightness: this.settings.popup.DIALOG_BACKDROP_BRIGHTNESS,
        };
    }

    update_simple_blur() {
        if (!this.simple_effects)
            return;

        const params = this.get_simple_params();
        this.simple_effects[0].params = params;
        this.backdrops.forEach(({ pipeline }) => {
            if (pipeline.pipelineId === null && pipeline.pipeline?.blur_effect)
                pipeline.pipeline.update_effect_params(pipeline.pipeline.blur_effect, params);
        });
    }

    update_pipeline() {
        const pipeline_id = this.get_pipeline_id();
        const inline_effects = pipeline_id === null ? this.simple_effects : null;
        this.backdrops.forEach(({ pipeline }) => {
            if (pipeline.pipelineId !== pipeline_id)
                pipeline.change_pipeline_to(pipeline_id, inline_effects);
        });
    }

    remove_backdrop(dialog) {
        const backdrop = this.backdrops.get(dialog);
        if (!backdrop)
            return;

        this.backdrops.delete(dialog);
        backdrop.bindings.forEach(binding => binding.unbind());
        backdrop.pipeline.destroy();
        backdrop.actor.destroy();
    }

    disable() {
        this.connections.disconnect_all();
        for (const dialog of this.backdrops.keys())
            this.remove_backdrop(dialog);
        this.simple_effects = null;
    }
}
