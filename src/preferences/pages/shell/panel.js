import Adw from 'gi://Adw';
import GObject from 'gi://GObject';

import { ui_template } from '../../resources.js';
import { bind_settings } from '../../bind_settings.js';

import '../../widgets/blur_mode_row.js';


export const Panel = GObject.registerClass({
    GTypeName: 'Panel',
    Template: ui_template('pages/shell/panel.ui'),
    InternalChildren: [
        'blur',
        'blur_mode_row',
        'pipeline_auto_mode_switch',
        'pipeline_choose_row',
        'pipeline_choose_auto_light_row',
        'pipeline_choose_auto_dark_row',
        'unblur_in_overview',
        'corner_radius',
        'rounded_corners',
        'no_corner_on_proximity',
        'force_light_text',
        'match_theme_in_overview',
        'override_background',
        'contrast_panel',
        'override_background_dynamically',
        'override_background_dynamically_mode',
        'gradient_panel',
        'gradient_panel_mode',
        'dtp_blur_original_panel'
    ],
}, class Panel extends Adw.PreferencesPage {
    constructor(preferences, pipelines_manager, pipelines_page) {
        super({});

        this.preferences = preferences;

        this._blur_mode_row.initialize(preferences.panel);
        this._pipeline_choose_row.initialize(
            preferences.panel, 'PIPELINE', pipelines_manager, pipelines_page
        );
        this._pipeline_choose_auto_light_row.initialize(
            preferences.panel, 'PIPELINE_LIGHT', pipelines_manager, pipelines_page
        );
        this._pipeline_choose_auto_dark_row.initialize(
            preferences.panel, 'PIPELINE_DARK', pipelines_manager, pipelines_page
        );

        bind_settings(preferences.panel, [
            ['blur', this._blur, 'active'],
            ['unblur-in-overview', this._unblur_in_overview, 'active'],
            ['pipeline-auto-mode', this._pipeline_auto_mode_switch, 'active'],
            ['corner-radius', this._corner_radius, 'value'],
            ['rounded-corners', this._rounded_corners, 'selected'],
            ['no-corner-on-proximity', this._no_corner_on_proximity, 'active'],
            ['force-light-text', this._force_light_text, 'active'],
            ['match-theme-in-overview', this._match_theme_in_overview, 'active'],
            ['override-background', this._override_background, 'active'],
            ['contrast-panel', this._contrast_panel, 'active'],
            ['override-background-dynamically', this._override_background_dynamically, 'active'],
            ['override-background-dynamically-mode', this._override_background_dynamically_mode, 'selected'],
            ['gradient-panel', this._gradient_panel, 'active'],
            ['gradient-panel-mode', this._gradient_panel_mode, 'selected'],
        ]);
        bind_settings(preferences.dash_to_panel, [
            ['blur-original-panel', this._dtp_blur_original_panel, 'active'],
        ]);

        preferences.panel.ROUNDED_CORNERS_changed(() => this.update_corner_rows());
        this.update_corner_rows();

        preferences.panel.OVERRIDE_BACKGROUND_DYNAMICALLY_changed(() => this.update_proximity_rows());
        preferences.panel.OVERRIDE_BACKGROUND_DYNAMICALLY_MODE_changed(() => this.update_proximity_rows());
        preferences.panel.GRADIENT_PANEL_changed(() => this.update_proximity_rows());
        this.update_proximity_rows();

    }

    update_corner_rows() {
        const rounded_corners = this.preferences.panel.ROUNDED_CORNERS;
        this._no_corner_on_proximity.visible = rounded_corners !== 3;
    }

    update_proximity_rows() {
        const panel = this.preferences.panel;
        const dynamic = panel.OVERRIDE_BACKGROUND_DYNAMICALLY;
        // the gradient is drawn while the panel is transparent, away from windows
        const transparent_away = dynamic && panel.OVERRIDE_BACKGROUND_DYNAMICALLY_MODE !== 1;
        this._override_background_dynamically_mode.visible = dynamic;
        this._gradient_panel.visible = transparent_away;
        this._gradient_panel_mode.visible = transparent_away && panel.GRADIENT_PANEL;
    }

});
