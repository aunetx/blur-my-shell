import Adw from 'gi://Adw';
import GObject from 'gi://GObject';

import { ui_template } from '../../resources.js';
import { bind_settings } from '../../bind_settings.js';


export const AppFolders = GObject.registerClass({
    GTypeName: 'AppFolders',
    Template: ui_template('pages/shell/app-folders.ui'),
    InternalChildren: [
        'blur',
        'pipeline_auto_mode_switch',
        'pipeline_choose_row',
        'pipeline_choose_auto_light_row',
        'pipeline_choose_auto_dark_row',
        'override_background',
        'style_dialogs',
        'automatic_style_row',
        'blur_behind_folders',
        'backdrop_pipeline_row',
    ],
}, class AppFolders extends Adw.PreferencesPage {
    constructor(preferences, pipelines_manager, pipelines_page) {
        super({});

        this._pipeline_choose_row.initialize(
            preferences.appfolder, 'PIPELINE', pipelines_manager, pipelines_page
        );
        this._pipeline_choose_auto_light_row.initialize(
            preferences.appfolder, 'PIPELINE_LIGHT', pipelines_manager, pipelines_page
        );
        this._pipeline_choose_auto_dark_row.initialize(
            preferences.appfolder, 'PIPELINE_DARK', pipelines_manager, pipelines_page
        );
        this._backdrop_pipeline_row.initialize(
            preferences.appfolder, 'PIPELINE_BACKDROP', pipelines_manager, pipelines_page
        );

        bind_settings(preferences.appfolder, [
            ['blur', this._blur, 'active'],
            ['pipeline-auto-mode', this._pipeline_auto_mode_switch, 'active'],
            ['override-background', this._override_background, 'active'],
            ['style-dialogs', this._style_dialogs, 'selected'],
            ['blur-behind-folders', this._blur_behind_folders, 'active'],
        ]);

        const automatic = 2;
        const update_automatic_style_row = () => {
            this._automatic_style_row.visible = this._override_background.active
                && this._pipeline_auto_mode_switch.active
                && this._style_dialogs.selected !== automatic;
        };
        this._override_background.connect('notify::active', update_automatic_style_row);
        this._pipeline_auto_mode_switch.connect('notify::active', update_automatic_style_row);
        this._style_dialogs.connect('notify::selected', update_automatic_style_row);
        this._automatic_style_row.connect('activated', () => {
            this._style_dialogs.selected = automatic;
        });
        update_automatic_style_row();
    }
});
