import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gtk from 'gi://Gtk';
import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { update_from_old_settings } from './settings/settings_updater.js';
import { PipelinesManager } from './pipelines/pipelines_manager.js';
import { Settings } from './settings/settings.js';
import { KEYS } from './settings/keys.js';
import { cancel_pick } from './dbus/client.js';

import { ICONS_RESOURCE_PATH } from './preferences/resources.js';
import { addMenu } from './preferences/menu.js';
import { watch_blur_pause } from './preferences/pause_banner.js';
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

        const pause_banner = new Adw.Banner();
        const stop_watching_blur_pause = watch_blur_pause(pause_banner, preferences);
        addMenu(window, preferences, pause_banner);

        const pipelines_page = new Pipelines(preferences, pipelines_manager, window, pause_banner);
        const applications_page = new Applications(
            preferences, window, pipelines_manager, pipelines_page
        );

        window.add(new ShellPage(preferences, pipelines_manager, pipelines_page, window, pause_banner));
        window.add(applications_page);
        window.add(pipelines_page);
        window.set_default_size(640, 840);

        window.connect('close-request', () => {
            stop_watching_blur_pause();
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
