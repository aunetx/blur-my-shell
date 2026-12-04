import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import * as Layout from 'resource:///org/gnome/shell/ui/layout.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { DynamicPipeline } from '../render/dynamic_surface.js';
import {
    get_component_style,
    get_pipeline_id,
    connect_system_style_changes,
} from '../conveniences/style.js';
import { AppFolderBlurMode } from '../settings/keys.js';

const FOLDER_DIALOG_ANIMATION_TIME = 200;
const FOLDER_DIALOG_SHADE_FACTOR = 0.25;
const SHELL_MAJOR_VERSION = parseInt(Config.PACKAGE_VERSION.split('.')[0]);

const DIALOGS_STYLES = [
    "appfolder-dialogs-transparent",
    "appfolder-dialogs-light",
    "appfolder-dialogs-dark"
];
const BACKDROP_ONLY_STYLE = 'appfolder-backdrop-only';

const AppFolderSurface = GObject.registerClass({
    GTypeName: 'BmsAppFolderSurface',
}, class AppFolderSurface extends St.Widget {
    vfunc_allocate(box) {
        super.vfunc_allocate(box);
        if (this.blurActor && this.viewBox)
            this.blurActor.allocate(this.viewBox.get_allocation_box());
    }
});

function blur_pipelines(dialog) {
    return [dialog._bms_appfolder_pipeline, dialog._bms_appfolder_backdrop_pipeline]
        .filter(Boolean);
}

function set_blur_opacity(dialog, factor) {
    dialog._bms_appfolder_blur_opacity = factor;
    blur_pipelines(dialog).forEach(pipeline => pipeline.set_opacity_factor(factor));
}

function stop_blur_animation(dialog) {
    dialog._bms_appfolder_blur_timeline?.stop();
    dialog._bms_appfolder_blur_timeline = null;
}

function animate_blur(dialog, target, mode) {
    stop_blur_animation(dialog);
    const start = dialog._bms_appfolder_blur_opacity;
    const settings = St.Settings.get();
    const duration = settings.enable_animations
        ? FOLDER_DIALOG_ANIMATION_TIME * settings.slow_down_factor
        : 0;
    if (duration === 0 || start === target) {
        set_blur_opacity(dialog, target);
        return;
    }
    const timeline = new Clutter.Timeline({
        // dialog stays mapped if the selected mode replaces either blur actor mid animation
        actor: dialog,
        duration,
    });
    timeline.set_progress_mode(mode);
    timeline.connect('new-frame', () => {
        const progress = timeline.get_progress();
        set_blur_opacity(dialog, start + (target - start) * progress);
    });
    timeline.connect('completed', () => {
        set_blur_opacity(dialog, target);
        dialog._bms_appfolder_blur_timeline = null;
    });
    dialog._bms_appfolder_blur_timeline = timeline;
    timeline.start();
}

function update_corner_radius(dialog) {
    const pipeline = dialog._bms_appfolder_pipeline;
    if (!pipeline)
        return;

    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const radius = dialog._viewBox.get_theme_node().get_border_radius(St.Corner.TOPLEFT);
    pipeline.set_corner_radius(radius / scale);
}

function reduce_background_shade(dialog) {
    const transition = dialog.get_transition('background-color');
    const color = (transition
        ? transition.get_interval().peek_final_value()
        : dialog.get_background_color()).copy();
    color.alpha = Math.round(color.alpha * FOLDER_DIALOG_SHADE_FACTOR);
    if (transition)
        transition.set_to(color);
    else
        dialog.set_background_color(color);
}

const setLighterBackground = function (...params) {
    const result = this._bms_original_setLighterBackground.apply(this, params);
    reduce_background_shade(this);
    return result;
};

function create_surface(dialog) {
    if (dialog._bms_appfolder_surface)
        return dialog._bms_appfolder_surface;

    const viewBox = dialog._viewBox;
    const container = viewBox.get_parent();
    // another extension may have restructured the dialog
    if (container !== dialog.child)
        return null;

    const surface = new AppFolderSurface({
        layout_manager: new Clutter.BinLayout(),
        style_class: container.style_class,
        style: container.style,
        x_align: container.x_align,
        y_align: container.y_align,
        x_expand: container.x_expand,
        y_expand: container.y_expand,
    });
    surface.viewBox = viewBox;
    container.remove_child(viewBox);
    surface.add_child(viewBox);
    dialog.set_child(surface);
    dialog._bms_appfolder_original_container = container;
    dialog._bms_appfolder_surface = surface;
    return surface;
}

function add_folder_blur(dialog, effects_manager, pipeline_id) {
    const surface = dialog._bms_appfolder_surface;
    const pipeline = new DynamicPipeline(
        effects_manager,
        global.blur_my_shell._pipelines_manager,
        pipeline_id,
        { corner_radius: 0 }
    );
    const actor = pipeline.create_actor('bms-appfolder-blurred-widget');
    pipeline.ownsActor = true;
    surface.blurActor = actor;
    surface.insert_child_below(actor, dialog._viewBox);
    pipeline.set_opacity_factor(dialog._bms_appfolder_blur_opacity);
    pipeline.attach_pipeline();
    dialog._bms_appfolder_pipeline = pipeline;
    update_corner_radius(dialog);
}

function remove_folder_blur(dialog) {
    dialog._bms_appfolder_surface.blurActor = null;
    dialog._bms_appfolder_pipeline?.destroy();
    dialog._bms_appfolder_pipeline = null;
}

/// The grid behind an open folder is blurred by a sibling placed under the dialog, which zooms its
/// child while opening. It covers the primary monitor like the dialog does, rather than following
/// the dialog, which can be laid out after it.
function add_backdrop(dialog, effects_manager, pipeline_id) {
    const pipeline = new DynamicPipeline(
        effects_manager,
        global.blur_my_shell._pipelines_manager,
        pipeline_id
    );
    const actor = pipeline.create_actor('bms-appfolder-backdrop');
    pipeline.ownsActor = true;
    actor.add_constraint(new Layout.MonitorConstraint({ primary: true }));
    dialog.bind_property('visible', actor, 'visible', GObject.BindingFlags.SYNC_CREATE);
    dialog.get_parent().insert_child_below(actor, dialog);
    pipeline.set_opacity_factor(dialog._bms_appfolder_blur_opacity);
    pipeline.attach_pipeline();
    dialog._bms_appfolder_backdrop_pipeline = pipeline;
}

function remove_backdrop(dialog) {
    dialog._bms_appfolder_backdrop_pipeline?.destroy();
    dialog._bms_appfolder_backdrop_pipeline = null;
}

function destroy_surface(dialog) {
    const surface = dialog._bms_appfolder_surface;
    if (!surface)
        return;

    const container = dialog._bms_appfolder_original_container;
    if (dialog.child === surface && dialog._viewBox.get_parent() === surface) {
        surface.remove_child(dialog._viewBox);
        container.set_child(dialog._viewBox);
        dialog.set_child(container);
    }
    surface.destroy();
    dialog._bms_appfolder_surface = null;
    dialog._bms_appfolder_original_container = null;
}

function set_folder_style(dialog, style) {
    for (const style_class of [...DIALOGS_STYLES, BACKDROP_ONLY_STYLE]) {
        if (style_class === style)
            dialog._viewBox.add_style_class_name(style_class);
        else
            dialog._viewBox.remove_style_class_name(style_class);
    }
}

function clicked_empty_folder_space(dialog, stage_x, stage_y) {
    if (!dialog._isOpen)
        return false;

    const view_box = dialog._viewBox;
    const [transformed, x, y] = view_box.transform_stage_point(stage_x, stage_y);
    if (!transformed || x < 0 || y < 0 || x >= view_box.width || y >= view_box.height)
        return false;

    // The scroll view receives clicks in the gaps between the reactive controls.
    const target = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, stage_x, stage_y);
    return target === dialog || target === dialog._view._scrollView;
}

function connect_empty_space_click(dialog) {
    if (SHELL_MAJOR_VERSION < 49) {
        // The built-in click action consumes the press on these Shell versions.
        const action = dialog.get_actions().find(action => action instanceof Clutter.ClickAction);
        if (!action)
            return undefined;

        const clicked_id = action.connect('clicked', () => {
            const button = action.get_button();
            if (button !== Clutter.BUTTON_PRIMARY && button !== 0)
                return;

            if (clicked_empty_folder_space(dialog, ...action.get_coords()))
                dialog.popdown();
        });
        return () => action.disconnect(clicked_id);
    }

    const gesture = new Clutter.ClickGesture({ required_button: Clutter.BUTTON_PRIMARY });
    const may_recognize_id = gesture.connect('may-recognize', () => {
        const { x, y } = gesture.get_coords_abs();
        return clicked_empty_folder_space(dialog, x, y);
    });
    const recognize_id = gesture.connect('recognize', () => dialog.popdown());
    // Let this gesture check the hit before GrabHelper's click gesture.
    dialog.add_action_full('bms-appfolder-empty-space-click', Clutter.EventPhase.CAPTURE, gesture);

    return () => {
        gesture.disconnect(may_recognize_id);
        gesture.disconnect(recognize_id);
        dialog.remove_action(gesture);
    };
}

function set_empty_space_dismissal(dialog, enabled) {
    if (enabled) {
        dialog._bms_appfolder_disconnect_empty_click ??= connect_empty_space_click(dialog);
    } else {
        dialog._bms_appfolder_disconnect_empty_click?.();
        delete dialog._bms_appfolder_disconnect_empty_click;
    }
}

const zoomAndFadeIn = function (...params) {
    blur_pipelines(this).forEach(pipeline => pipeline.attach_pipeline());
    if (!this._bms_appfolder_blur_timeline)
        set_blur_opacity(this, 0);
    animate_blur(this, 1, Clutter.AnimationMode.EASE_OUT_QUAD);

    const result = this._bms_original_zoomAndFadeIn.apply(this, params);
    reduce_background_shade(this);
    if (
        this._bms_original_sourceMappedId === 0
        && !this._bms_created_sourceMappedId
        && this._sourceMappedId
    )
        this._bms_created_sourceMappedId = this._sourceMappedId;
    return result;
};

const zoomAndFadeOut = function (...params) {
    if (this._isOpen && this._source.mapped)
        animate_blur(this, 0, Clutter.AnimationMode.EASE_IN_QUAD);

    return this._bms_original_zoomAndFadeOut.apply(this, params);
};


export const AppFoldersBlur = class AppFoldersBlur {
    constructor(connections, settings, effects_manager) {
        this.connections = connections;
        this.settings = settings;
        this.effects_manager = effects_manager;
        this.dialogs = new Set();
        this.blur_idle_id = 0;
        this.enabled = false;
    }

    enable() {
        if (this.enabled)
            return;

        this._log("blurring appfolders");
        this.enabled = true;

        const appDisplay = this.get_app_display();
        if (appDisplay._folderIcons.length > 0)
            this.queue_blur_appfolders();

        this.connections.connect(
            appDisplay, 'view-loaded', _ => this.queue_blur_appfolders()
        );

        connect_system_style_changes(this.connections, () => {
            if (this.settings.appfolder.PIPELINE_AUTO_MODE)
                this.update_pipeline();
            if (this.settings.appfolder.PIPELINE_BACKDROP_AUTO_MODE)
                this.update_backdrop_pipeline();
            this.blur_appfolders();
        });
    }

    queue_blur_appfolders() {
        if (this.blur_idle_id)
            return;

        this.blur_idle_id = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this.blur_idle_id = 0;
            this.blur_appfolders();
            return GLib.SOURCE_REMOVE;
        });
    }

    get_app_display() {
        return Main.overview._overview.controls._appDisplay;
    }

    blur_appfolders() {
        const settings = this.settings.appfolder;
        const backdrop_only = settings.BLUR_MODE === AppFolderBlurMode.BACKDROP_ONLY;
        const style = backdrop_only
            ? BACKDROP_ONLY_STYLE
            : DIALOGS_STYLES[this.get_folder_style() - 1];

        for (const icon of this.get_app_display()._folderIcons) {
            icon._ensureFolderDialog();
            const dialog = icon._dialog;

            if (!this.dialogs.has(dialog)) {
                if (!create_surface(dialog))
                    continue;

                dialog._bms_appfolder_blur_opacity = dialog._isOpen ? 1 : 0;
                dialog._bms_original_zoomAndFadeIn = dialog._zoomAndFadeIn;
                dialog._bms_original_zoomAndFadeOut = dialog._zoomAndFadeOut;
                dialog._bms_original_setLighterBackground = dialog._setLighterBackground;
                dialog._bms_original_sourceMappedId = dialog._sourceMappedId;
                this.dialogs.add(dialog);
                this.connections.connect(dialog, 'destroy', () => {
                    set_empty_space_dismissal(dialog, false);
                    stop_blur_animation(dialog);
                    remove_folder_blur(dialog);
                    remove_backdrop(dialog);
                    dialog._bms_appfolder_original_container?.destroy();
                    this.dialogs.delete(dialog);
                });
                this.connections.connect(dialog._viewBox, 'style-changed',
                    () => update_corner_radius(dialog));
                this.connections.connect(dialog, 'notify::mapped', () => {
                    if (!dialog.mapped) {
                        stop_blur_animation(dialog);
                        set_blur_opacity(dialog, 0);
                    }
                });
            }

            if (backdrop_only)
                remove_folder_blur(dialog);
            else if (!dialog._bms_appfolder_pipeline)
                add_folder_blur(dialog, this.effects_manager, get_pipeline_id(settings));

            if (settings.BLUR_MODE === AppFolderBlurMode.FOLDER_ONLY)
                remove_backdrop(dialog);
            else if (!dialog._bms_appfolder_backdrop_pipeline)
                add_backdrop(
                    dialog, this.effects_manager, get_pipeline_id(settings, 'PIPELINE_BACKDROP')
                );

            set_folder_style(dialog, style);
            set_empty_space_dismissal(dialog, backdrop_only);

            dialog._zoomAndFadeIn = zoomAndFadeIn;
            dialog._zoomAndFadeOut = zoomAndFadeOut;
            if (dialog._setLighterBackground !== setLighterBackground) {
                dialog._setLighterBackground = setLighterBackground;
                if (dialog._isOpen)
                    dialog._setLighterBackground(false);
            }
        }
    }

    get_folder_style() {
        const style = this.settings.appfolder.STYLE_DIALOGS;
        if (style >= 0 && style <= 3)
            return style;

        const FOLDER_STYLE = get_component_style(
            this.settings.appfolder.STYLE_DIALOGS,
            DIALOGS_STYLES
        );

        return FOLDER_STYLE + 1;
    }

    update_pipeline() {
        const pipeline_id = get_pipeline_id(this.settings.appfolder);
        this.dialogs.forEach(dialog =>
            dialog._bms_appfolder_pipeline?.change_pipeline_to(pipeline_id));
    }

    update_backdrop_pipeline() {
        const pipeline_id = get_pipeline_id(this.settings.appfolder, 'PIPELINE_BACKDROP');
        this.dialogs.forEach(dialog =>
            dialog._bms_appfolder_backdrop_pipeline?.change_pipeline_to(pipeline_id));
    }

    disable() {
        this._log("removing blur from appfolders");
        this.enabled = false;

        if (this.blur_idle_id) {
            GLib.Source.remove(this.blur_idle_id);
            this.blur_idle_id = 0;
        }

        this.dialogs.forEach(dialog => {
            set_empty_space_dismissal(dialog, false);
            stop_blur_animation(dialog);
            if (
                dialog._bms_created_sourceMappedId
                && dialog._sourceMappedId === dialog._bms_created_sourceMappedId
            ) {
                dialog._source.disconnect(dialog._sourceMappedId);
                dialog._sourceMappedId = 0;
            }
            if (dialog._zoomAndFadeIn === zoomAndFadeIn)
                dialog._zoomAndFadeIn = dialog._bms_original_zoomAndFadeIn;
            if (dialog._zoomAndFadeOut === zoomAndFadeOut)
                dialog._zoomAndFadeOut = dialog._bms_original_zoomAndFadeOut;
            if (dialog._setLighterBackground === setLighterBackground) {
                dialog._setLighterBackground = dialog._bms_original_setLighterBackground;
                if (dialog._isOpen)
                    dialog._setLighterBackground(false);
            }
            remove_folder_blur(dialog);
            remove_backdrop(dialog);
            destroy_surface(dialog);
            set_folder_style(dialog);
            delete dialog._bms_appfolder_blur_opacity;
            delete dialog._bms_original_zoomAndFadeIn;
            delete dialog._bms_original_zoomAndFadeOut;
            delete dialog._bms_original_setLighterBackground;
            delete dialog._bms_original_sourceMappedId;
            delete dialog._bms_created_sourceMappedId;
        });
        this.dialogs.clear();

        this.connections.disconnect_all();
    }

    _log(str) {
        if (this.settings.DEBUG)
            console.log(`[Blur my Shell > appfolders]   ${str}`);
    }
};
