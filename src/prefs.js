import Gdk from 'gi://Gdk';
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import { ExtensionPreferences, gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { update_from_old_settings } from './settings/settings_updater.js';
import { PipelinesManager } from './pipelines/pipelines_manager.js';
import { Settings } from './settings/settings.js';
import { KEYS } from './settings/keys.js';
import { cancel_pick } from './dbus/client.js';

import { ICONS_RESOURCE_PATH } from './preferences/resources.js';
import { addMenu } from './preferences/menu.js';
import { ShellPage } from './preferences/pages/shell/index.js';
import { Applications } from './preferences/pages/applications.js';
import { Pipelines } from './preferences/pages/pipelines/index.js';

import './preferences/widgets/pipeline_choose_row.js';


export default class BlurMyShellPreferences extends ExtensionPreferences {
    constructor(metadata) {
        super(metadata);

        Gtk.IconTheme.get_for_display(Gdk.Display.get_default())
            .add_resource_path(ICONS_RESOURCE_PATH);
    }

    fillPreferencesWindow(window) {
        const gsettings = this.getSettings();
        update_from_old_settings(gsettings);

        const preferences = new Settings(KEYS, gsettings);
        const pipelines_manager = new PipelinesManager(preferences);

        addMenu(window, preferences);

        const pipelines_page = new Pipelines(preferences, pipelines_manager, window);
        const applications_page = new Applications(
            preferences, window, pipelines_manager, pipelines_page
        );

        window.add(new ShellPage(preferences, pipelines_manager, pipelines_page, window));
        window.add(applications_page);
        window.add(pipelines_page);
        const lab = new Adw.PreferencesPage({ title: 'Kawase', icon_name: 'applications-engineering-symbolic' });
        const group = new Adw.PreferencesGroup({
            title: _('Dynamic Dual Kawase'),
            description: _('These settings only affect dynamic blur. Use the same radius and background when comparing modes.'),
        });
        const modes = ['original', 'asymmetric', 'single-pass'];
        const mode = new Adw.ComboRow({
            title: _('Reconstruction'),
            model: Gtk.StringList.new([_('Original'), _('Asymmetric'), _('Single-pass')]),
            selected: modes.indexOf(gsettings.get_string('dynamic-kawase-mode')),
        });
        mode.connect('notify::selected', () => gsettings.set_string('dynamic-kawase-mode', modes[mode.selected]));
        const modeId = gsettings.connect('changed::dynamic-kawase-mode', () => {
            mode.selected = modes.indexOf(gsettings.get_string('dynamic-kawase-mode'));
        });
        const limit = new Adw.SwitchRow({
            title: _('Limit blur updates to 30 FPS'),
            subtitle: _('The desktop keeps its refresh rate. Blur updates immediately when you move or resize a window.'),
        });
        gsettings.bind('dynamic-kawase-limit', limit, 'active', Gio.SettingsBindFlags.DEFAULT);
        const stats = new Adw.SwitchRow({
            title: _('Log performance metrics'),
            subtitle: _('Write metrics to the GNOME Shell log every 5 seconds with the BMS-Kawase tag.'),
        });
        gsettings.bind('dynamic-kawase-stats', stats, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(mode);
        group.add(limit);
        for (const [key, title] of [
            ['capture', _('Also limit backdrop captures to 30 FPS')],
            ['cache', _('Reuse the final texture')],
        ]) {
            const row = new Adw.SwitchRow({ title });
            gsettings.bind('dynamic-kawase-' + key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            gsettings.bind('dynamic-kawase-limit', row, 'sensitive', Gio.SettingsBindFlags.GET);
            group.add(row);
        }
        group.add(stats);
        lab.add(group);
        window.add(lab);
        window.set_default_size(640, 840);

        window.connect('close-request', () => {
            gsettings.disconnect(modeId);
            cancel_pick();
            applications_page.cleanup();
            pipelines_page.cleanup();
            pipelines_manager.destroy();
            preferences.disconnect_all_settings();
            return false;
        });

        window.search_enabled = true;
    }
}
