import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { QuickToggle, SystemIndicator } from 'resource:///org/gnome/shell/ui/quickSettings.js';
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

import { Connections } from '../conveniences/connections.js';
import { PauseTile } from '../settings/blur_pause.js';

export class PauseBlurTile {
    constructor(settings) {
        this._settings = settings;
        this._connections = new Connections();
        this._indicator = new SystemIndicator();
        this._toggle = new QuickToggle({
            title: _('Pause Blur'),
            icon_name: 'media-playback-pause-symbolic',
            toggle_mode: true,
            visible: false,
        });

        this._connections.connect(this._toggle, 'clicked', () => {
            const state = this._toggle.checked ? PauseTile.PAUSED : PauseTile.UNPAUSED;
            if (!settings.settings.set_string('quick-settings-pause', state))
                this._toggle.checked = settings.QUICK_SETTINGS_PAUSE === PauseTile.PAUSED;
        });
        this._connections.connect(Main.sessionMode, 'updated', () => this._update_visibility());

        this._indicator.quickSettingsItems.push(this._toggle);
        Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);
    }

    update({ manual, power_saver }) {
        this._toggle.checked = manual;
        this._toggle.subtitle = power_saver ? _('Paused by Power Saver') : null;
        this._update_visibility();
    }

    _update_visibility() {
        this._toggle.visible = Main.sessionMode.allowSettings
            && this._settings.QUICK_SETTINGS_PAUSE !== PauseTile.HIDDEN;
    }

    destroy() {
        this._connections.disconnect_all();
        this._toggle.destroy();
        this._indicator.destroy();
        this._toggle = null;
        this._indicator = null;
        this._settings = null;
    }
}
