import Adw from 'gi://Adw';
import GObject from 'gi://GObject';

import { ui_template } from '../../resources.js';
import { bind_settings } from '../../bind_settings.js';
import { POPUP_CORNER_RADIUS_KEYS } from '../../../settings/keys.js';

import '../../widgets/blur_mode_row.js';


const BLUR_KEYS = [
    'blur-menus',
    'blur-candidates',
    'blur-quick-settings',
    'blur-submenus',
    'blur-screenshot',
    'blur-calendar',
    'blur-notifications',
    'blur-switchers',
    'blur-osds',
    'blur-resize-popups',
    'blur-dialogs',
    'blur-keyboard'
];

const to_child_id = key => key.replaceAll('-', '_');


export const PopupBlur = GObject.registerClass({
    GTypeName: 'PopupBlur',
    Template: ui_template('pages/shell/popup.ui'),
    InternalChildren: [
        'blur',
        'blur_mode_row',
        'pipeline_auto_mode_switch',
        'pipeline_choose_row',
        'pipeline_choose_auto_light_row',
        'pipeline_choose_auto_dark_row',
        'blur_behind_dialogs',
        'dialog_backdrop_pipeline',
        'override_background',
        'show_border',
        'show_shadow',
        'style_popup',
        'preserve_shell_theme',
        'override_corner_radii',
        'rounded_corners',
        ...BLUR_KEYS.map(to_child_id),
        ...POPUP_CORNER_RADIUS_KEYS.map(to_child_id)
    ],
}, class PopupBlur extends Adw.PreferencesPage {
    constructor(preferences, pipelines_manager, pipelines_page) {
        super({});

        this._blur_mode_row.initialize(preferences.popup);
        this._dialog_backdrop_pipeline.initialize(
            preferences.popup, 'PIPELINE_DIALOG_BACKDROP', pipelines_manager, pipelines_page
        );
        this._pipeline_choose_row.initialize(
            preferences.popup, 'PIPELINE', pipelines_manager, pipelines_page
        );
        this._pipeline_choose_auto_light_row.initialize(
            preferences.popup, 'PIPELINE_LIGHT', pipelines_manager, pipelines_page
        );
        this._pipeline_choose_auto_dark_row.initialize(
            preferences.popup, 'PIPELINE_DARK', pipelines_manager, pipelines_page
        );

        bind_settings(preferences.popup, [
            ['blur', this._blur, 'active'],
            ['pipeline-auto-mode', this._pipeline_auto_mode_switch, 'active'],
            ['blur-behind-dialogs', this._blur_behind_dialogs, 'active'],
            ...BLUR_KEYS.map(key => [key, this[`_${to_child_id(key)}`], 'active']),
            ['override-background', this._override_background, 'active'],
            ['show-border', this._show_border, 'active'],
            ['show-shadow', this._show_shadow, 'active'],
            ['style-popup', this._style_popup, 'selected'],
            ['preserve-shell-theme', this._preserve_shell_theme, 'active'],
            ['override-corner-radii', this._override_corner_radii, 'enable-expansion'],
            ['rounded-corners', this._rounded_corners, 'selected'],
            ...POPUP_CORNER_RADIUS_KEYS.map(key => [key, this[`_${to_child_id(key)}`], 'value']),
        ]);

    }
});
