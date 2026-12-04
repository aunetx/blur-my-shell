import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { ModalDialog } from 'resource:///org/gnome/shell/ui/modalDialog.js';

import { Connections } from '../../conveniences/connections.js';
import { get_pipeline_id } from '../../conveniences/style.js';
import { DynamicPipeline } from '../../render/dynamic_surface.js';
import { getBackdropSibling } from './surface/stack.js';

const BACKDROP_NAME = 'bms-dialog-backdrop';

/// Blurs the whole screen behind modal dialogs that dim it, like the power off dialog. The blur is
/// drawn below the dialog and its own blur so it never captures them, and follows the visibility and
/// opacity of the dialog to fade in and out with it.
export class DialogBackdrops {
    constructor(settings, effects_manager) {
        this.settings = settings;
        this.effects_manager = effects_manager;
        this.connections = new Connections();
        this.backdrops = new Map();
    }

    enable() {
        const group = Main.layoutManager.modalDialogGroup;
        group.get_children().forEach(dialog => this.track(dialog));
        this.connections.connect(group, 'child-added', (_, dialog) => this.track(dialog));
        this.connections.connect(group, 'child-removed', (_, dialog) => {
            if (dialog instanceof ModalDialog) {
                this.connections.disconnect_all_for(dialog);
                this.remove_backdrop(dialog);
            }
        });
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

        const pipeline = new DynamicPipeline(
            this.effects_manager,
            global.blur_my_shell._pipelines_manager,
            get_pipeline_id(this.settings.popup)
        );
        const actor = pipeline.create_actor(BACKDROP_NAME);
        // Shell binds the modal itself to the stage. Using the same source avoids a layout
        // dependency between siblings in the dialog group's BinLayout.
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

    update_pipeline() {
        this.backdrops.forEach(({ pipeline }) =>
            pipeline.change_pipeline_to(get_pipeline_id(this.settings.popup)));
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
    }
}
