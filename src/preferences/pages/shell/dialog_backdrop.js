import Adw from 'gi://Adw';
import GObject from 'gi://GObject';

import { bind_settings } from '../../bind_settings.js';
import { ui_template } from '../../resources.js';

import '../../widgets/pipeline_choose_row.js';


export const DialogBackdropPage = GObject.registerClass({
    GTypeName: 'DialogBackdropPage',
    Template: ui_template('pages/shell/dialog-backdrop.ui'),
    InternalChildren: [
        'blur',
        'mode',
        'radius_row',
        'radius',
        'brightness_row',
        'brightness',
        'pipeline_row',
    ],
}, class DialogBackdropPage extends Adw.PreferencesPage {
    constructor(preferences, pipelines_manager, pipelines_page) {
        super({});
        this._pipeline_row.initialize(
            preferences, 'PIPELINE_DIALOG_BACKDROP', pipelines_manager, pipelines_page
        );
        bind_settings(preferences, [
            ['blur-behind-dialogs', this._blur, 'active'],
            ['dialog-backdrop-mode', this._mode, 'selected'],
            ['dialog-backdrop-radius', this._radius, 'value'],
            ['dialog-backdrop-brightness', this._brightness, 'value'],
        ]);

        this._mode.connect('notify::selected', () => this.update_mode());
        this.update_mode();
    }

    update_mode() {
        const simple = this._mode.selected === 0;
        this._radius_row.visible = simple;
        this._brightness_row.visible = simple;
        this._pipeline_row.visible = !simple;
    }
});
