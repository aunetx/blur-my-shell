import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const SESSION_MANAGER = 'org.gnome.SessionManager';
const SESSION_MANAGER_PATH = '/org/gnome/SessionManager';
const MPRIS_PREFIX = 'org.mpris.MediaPlayer2.';
const MPRIS_PATH = '/org/mpris/MediaPlayer2';

// several signals follow each other when a video starts
const UPDATE_DELAY = 250;
// keep the window opaque through a short pause, like when seeking or between two videos, and because
// the title goes away slightly before the inhibitor when a video is paused
const STOP_DELAY = 3000;
// a paused video is often still being looked at
const PAUSE_DELAY = 5 * 60 * 1000;

/// Chromium browsers are "chrome" as inhibitor and "chromium.instance1" as player.
function same_app(a, b) {
    const [first, second] = [a, b].map(id => id.toLowerCase().replace('chromium', 'chrome'));
    return first.includes(second) || second.includes(first);
}

/// Knows which windows are playing a video. Applications inhibit the session while they play one,
/// with a reason like "Playing video" or "Video Wake Lock", and MPRIS tells its title, to find the
/// right window among those of a browser.
export class PlayingVideos {
    constructor(meta_windows, on_change) {
        this.meta_windows = meta_windows;
        this.on_change = on_change;
        this.videos = [];
        this.found_titles = new Set();
        this.subscriptions = [];
        this.gone_since = new Map();
        this.timeout_id = 0;
        this.due_at = 0;
        this.cancellable = null;
        this.update_again = false;
    }

    enable() {
        if (this.subscriptions.length > 0)
            return;

        const listen = (sender, iface, member, path) => this.subscriptions.push(
            Gio.DBus.session.signal_subscribe(
                sender, iface, member, path, null, Gio.DBusSignalFlags.NONE,
                () => this.schedule_update(UPDATE_DELAY)
            )
        );
        listen(SESSION_MANAGER, SESSION_MANAGER, 'InhibitorAdded', SESSION_MANAGER_PATH);
        listen(SESSION_MANAGER, SESSION_MANAGER, 'InhibitorRemoved', SESSION_MANAGER_PATH);
        listen(null, 'org.freedesktop.DBus.Properties', 'PropertiesChanged', MPRIS_PATH);

        this.update();
    }

    disable() {
        this.subscriptions.forEach(id => Gio.DBus.session.signal_unsubscribe(id));
        this.subscriptions = [];
        this.clear_timeout();
        this.cancellable?.cancel();
        this.cancellable = null;
        this.update_again = false;
        this.videos = [];
        this.found_titles.clear();
        this.gone_since.clear();
    }

    includes(meta_window) {
        const is_from = (app, win) => Boolean(win.get_wm_class()) && same_app(app, win.get_wm_class());
        const has_title = (title, win) => (win.get_title() ?? '').includes(title);

        return this.videos.some(({ app, titles }) => {
            if (!is_from(app, meta_window))
                return false;

            // A muted video has no title, and a page can choose one that isn't in the title of its window.
            // Then any window of the application could be playing it.
            const windows = [...this.meta_windows].filter(win => is_from(app, win));
            return titles.length === 0 || titles.some(title => {
                if (windows.some(win => has_title(title, win)))
                    this.found_titles.add(title);
                // a title that was found and is gone belongs to a hidden tab or a closed window
                return has_title(title, meta_window) || !this.found_titles.has(title);
            });
        });
    }

    clear_timeout() {
        if (this.timeout_id)
            GLib.Source.remove(this.timeout_id);
        this.timeout_id = 0;
    }

    schedule_update(delay) {
        const due_at = GLib.get_monotonic_time() / 1000 + delay;
        // never postpone an update, or a player sending signals continuously would prevent it
        if (this.timeout_id && this.due_at <= due_at)
            return;

        this.clear_timeout();
        this.due_at = due_at;
        this.timeout_id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this.timeout_id = 0;
            this.update();
            return GLib.SOURCE_REMOVE;
        });
    }

    async update() {
        if (this.cancellable) {
            this.update_again = true;
            return;
        }
        const cancellable = this.cancellable = new Gio.Cancellable();

        let videos, paused;
        try {
            [videos, paused] = await this.find_videos(cancellable);
        } catch (e) {
            if (!cancellable.is_cancelled())
                console.warn(`[Blur my Shell > playing videos] ${e.message}`);
        }
        if (cancellable.is_cancelled())
            return;

        this.cancellable = null;
        if (this.update_again) {
            this.update_again = false;
            this.schedule_update(UPDATE_DELAY);
        }
        if (!videos)
            return;

        videos = this.keep_recent(videos, paused);
        if (JSON.stringify(videos) === JSON.stringify(this.videos))
            return;

        this.videos = videos;
        const titles = videos.flatMap(video => video.titles);
        this.found_titles.forEach(title => titles.includes(title) || this.found_titles.delete(title));
        this.on_change();
    }

    /// Keeps the videos, or their titles, that went away recently. `paused` has the names of the paused
    /// players.
    keep_recent(videos, paused) {
        const now = GLib.get_monotonic_time() / 1000;
        const gone_since = new Map();
        const kept = this.videos.filter(({ app, titles }) => {
            const video = videos.find(video => video.app === app);
            if (video && (video.titles.length > 0 || titles.length === 0))
                return false;

            const since = this.gone_since.get(app) ?? now;
            const is_paused = !video && paused.some(name => same_app(app, name));
            const left = since + (is_paused ? PAUSE_DELAY : STOP_DELAY) - now;
            if (left <= 0)
                return false;

            gone_since.set(app, since);
            this.schedule_update(Math.ceil(left));
            return true;
        });
        this.gone_since = gone_since;
        return [...videos.filter(({ app }) => !gone_since.has(app)), ...kept];
    }

    /// The videos that are playing, and the names of the paused players.
    async find_videos(cancellable) {
        const apps = await this.get_video_apps(cancellable);
        if (apps.length === 0 && this.videos.length === 0)
            return [[], []];

        const players = await this.get_players(cancellable);
        const videos = apps.map(app => ({
            app,
            titles: players
                .filter(({ name, status, title }) => status === 'Playing' && title && same_app(app, name))
                .map(({ title }) => title),
        }));
        return [videos, players.filter(({ status }) => status === 'Paused').map(({ name }) => name)];
    }

    async get_video_apps(cancellable) {
        const [paths] = await this.call(
            SESSION_MANAGER, SESSION_MANAGER_PATH, SESSION_MANAGER, 'GetInhibitors', null, cancellable
        );
        const apps = await Promise.all(paths.map(async path => {
            const get = async method => (await this.call(
                SESSION_MANAGER, path, `${SESSION_MANAGER}.Inhibitor`, method, null, cancellable
            ))[0];
            try {
                if (!/video/i.test(await get('GetReason')))
                    return null;
                return GLib.path_get_basename(await get('GetAppId')).replace(/\.desktop$/, '');
            } catch {
                // the inhibitor was removed in the meantime
                return null;
            }
        }));
        return [...new Set(apps.filter(Boolean))];
    }

    async get_players(cancellable) {
        const [names] = await this.call(
            'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'ListNames',
            null, cancellable
        );
        const players = await Promise.all(
            names.filter(name => name.startsWith(MPRIS_PREFIX)).map(async name => {
                try {
                    const [player] = await this.call(
                        name, MPRIS_PATH, 'org.freedesktop.DBus.Properties', 'GetAll',
                        new GLib.Variant('(s)', ['org.mpris.MediaPlayer2.Player']), cancellable
                    );
                    return {
                        name: name.slice(MPRIS_PREFIX.length).split('.instance')[0],
                        status: player.PlaybackStatus,
                        title: player.Metadata?.['xesam:title']?.trim(),
                    };
                } catch {
                    // the player was closed in the meantime, or does not answer
                    return null;
                }
            })
        );
        return players.filter(Boolean);
    }

    call(name, path, iface, method, parameters, cancellable) {
        return new Promise((resolve, reject) => Gio.DBus.session.call(
            name, path, iface, method, parameters, null,
            Gio.DBusCallFlags.NO_AUTO_START, 2000, cancellable,
            (connection, result) => {
                try {
                    resolve(connection.call_finish(result).recursiveUnpack());
                } catch (e) {
                    reject(e);
                }
            }
        ));
    }
}
