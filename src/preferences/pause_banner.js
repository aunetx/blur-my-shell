import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import { gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { get_blur_pause } from '../settings/blur_pause.js';

export function watch_blur_pause(banner, preferences) {
    const monitor = Gio.PowerProfileMonitor.dup_default();
    const update = () => {
        const { manual, power_saver } = get_blur_pause(preferences, monitor);
        if (manual && power_saver)
            banner.title = _('Blur is paused by Quick Settings and Power Saver.');
        else if (manual)
            banner.title = _('Blur is paused by Quick Settings.');
        else if (power_saver)
            banner.title = _('Blur is paused by Power Saver.');

        banner.revealed = manual || power_saver;
    };

    const monitor_id = monitor.connect('notify::power-saver-enabled', update);
    preferences.POWER_SAVER_changed(update);
    preferences.QUICK_SETTINGS_PAUSE_changed(update);
    update();

    return () => monitor.disconnect(monitor_id);
}

export function add_pause_banner(toolbar, source) {
    const banner = new Adw.Banner();
    source.bind_property('title', banner, 'title', GObject.BindingFlags.SYNC_CREATE);
    source.bind_property('revealed', banner, 'revealed', GObject.BindingFlags.SYNC_CREATE);
    toolbar.add_top_bar(banner);
}
