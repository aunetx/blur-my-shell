import Adw from 'gi://Adw';
import GObject from 'gi://GObject';

import { AppFolderBlurMode } from '../../../settings/keys.js';
import { ui_template } from '../../resources.js';
import { bind_settings } from '../../bind_settings.js';


export const AppFolders = GObject.registerClass({
    GTypeName: 'AppFolders',
    Template: ui_template('pages/shell/app-folders.ui'),
    InternalChildren: [
        'blur',
        'blur_mode',
        'folder_pipeline_group',
        'pipeline_auto_mode_switch',
        'pipeline_choose_row',
        'pipeline_choose_auto_light_row',
        'pipeline_choose_auto_dark_row',
        'backdrop_pipeline_group',
        'backdrop_pipeline_auto_mode_switch',
        'backdrop_pipeline_row',
        'backdrop_pipeline_light_row',
        'backdrop_pipeline_dark_row',
        'style_dialogs',
    ],
}, class AppFolders extends Adw.PreferencesPage {
    constructor(preferences, pipelines_manager, pipelines_page) {
        super({});

        const appfolder = preferences.appfolder;
        const pipeline_rows = [
            [this._pipeline_choose_row, 'PIPELINE'],
            [this._pipeline_choose_auto_light_row, 'PIPELINE_LIGHT'],
            [this._pipeline_choose_auto_dark_row, 'PIPELINE_DARK'],
            [this._backdrop_pipeline_row, 'PIPELINE_BACKDROP'],
            [this._backdrop_pipeline_light_row, 'PIPELINE_BACKDROP_LIGHT'],
            [this._backdrop_pipeline_dark_row, 'PIPELINE_BACKDROP_DARK'],
        ];
        for (const [row, property] of pipeline_rows)
            row.initialize(appfolder, property, pipelines_manager, pipelines_page);

        bind_settings(appfolder, [
            ['blur', this._blur, 'active'],
            ['blur-mode', this._blur_mode, 'selected'],
            ['pipeline-auto-mode', this._pipeline_auto_mode_switch, 'active'],
            ['pipeline-backdrop-auto-mode', this._backdrop_pipeline_auto_mode_switch, 'active'],
            ['style-dialogs', this._style_dialogs, 'selected'],
        ]);

        const update_groups = () => {
            const mode = this._blur_mode.selected;
            this._folder_pipeline_group.visible = mode !== AppFolderBlurMode.BACKDROP_ONLY;
            this._backdrop_pipeline_group.visible = mode !== AppFolderBlurMode.FOLDER_ONLY;
        };
        this._blur_mode.connect('notify::selected', update_groups);
        update_groups();
    }
});
