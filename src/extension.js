import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

import { update_from_old_settings } from './settings/settings_updater.js';
import { PipelinesManager } from './pipelines/pipelines_manager.js';
import { EffectsManager } from './pipelines/effects_manager.js';
import { Connections } from './conveniences/connections.js';
import { Settings } from './settings/settings.js';
import { KEYS } from './settings/keys.js';

import { PanelBlur } from './components/panel/index.js';
import { OverviewBlur } from './components/overview.js';
import { DashBlur } from './components/dock/dash_to_dock.js';
import { LockscreenBlur } from './components/lockscreen.js';
import { AppFoldersBlur } from './components/appfolders.js';
import { WindowListBlur } from './components/window_list.js';
import { CoverflowAltTabBlur } from './components/coverflow_alt_tab.js';
import { ApplicationsBlur } from './components/applications/index.js';
import { ScreenshotBlur } from './components/screenshot.js';
import { PopupBlur } from './components/popup/index.js';
import { connect_component_settings } from './components/settings_connections.js';
import { enable_system_style, disable_system_style } from './conveniences/style.js';
import { track_painted_views } from './render/backdrop/painted_view.js';
import { SharedBackgrounds } from './render/static_blur/shared_backgrounds.js';
import { clear_snippets } from './render/shader/snippet_cache.js';


/// How long after the startup animation the popups get blurred, in milliseconds. Restyling them all
/// is slow, and at startup-complete it would hold up the last frames of the animation.
const POPUP_STARTUP_DELAY = 800;

/// The main extension class, created when the GNOME Shell is loaded.
export default class BlurMyShell extends Extension {
    /// Enables the extension.
    enable() {
        // exposed to other extensions, and useful when debugging
        global.blur_my_shell = this;

        const gsettings = this.getSettings();
        update_from_old_settings(gsettings);

        // needs to be created before logging, as it checks for DEBUG
        this._settings = new Settings(KEYS, gsettings);

        this._log("enabling extension...");

        this._connection = new Connections;
        this._connections = [this._connection];
        this._startup_complete_id = 0;
        this._popup_delay_id = 0;
        this._user_session_mode_enabled = false;
        this._paused = false;

        // the shell destroys its UI on shutdown without disabling extensions, and runs the idle
        // callbacks queued during that teardown afterwards, when every actor is already disposed
        this._connection.connect(Main.uiGroup, 'destroy', () => this.disable());
        track_painted_views(this._connection);
        enable_system_style();

        // shared by every component so that effects are pooled instead of re-created
        this._effects_manager = new EffectsManager(this._connection);
        this._pipelines_manager = new PipelinesManager(this._settings);
        this._shared_backgrounds = new SharedBackgrounds(
            this._connection, this._effects_manager, this._pipelines_manager
        );

        const init = () => {
            const connection = new Connections;
            this._connections.push(connection);
            return [connection, this._settings, this._effects_manager];
        };

        const [overview_connection] = init();
        this._overview_blur = new OverviewBlur(overview_connection, this._settings,
            () => this._panel_blur.dynamic_overview.refresh_backgrounds());
        this._panel_blur = new PanelBlur(...init(), this._overview_blur);
        this._dash_to_dock_blur = new DashBlur(...init());
        this._lockscreen_blur = new LockscreenBlur(...init());
        this._appfolder_blur = new AppFoldersBlur(...init());
        this._window_list_blur = new WindowListBlur(...init());
        this._coverflow_alt_tab_blur = new CoverflowAltTabBlur(...init());
        this._applications_blur = new ApplicationsBlur(...init());
        this._screenshot_blur = new ScreenshotBlur(...init());
        this._popup = new PopupBlur(...init());
        this._power_profile_monitor = Gio.PowerProfileMonitor.dup_default();
        this._connection.connect(
            this._power_profile_monitor,
            'notify::power-saver-enabled',
            () => this._update_power_saver()
        );

        connect_component_settings(this);

        // the lockscreen blur is the only one needed in both `user` and `unlock-dialog` modes
        this._enable_component(this._lockscreen_blur, this._settings.lockscreen.BLUR);
        this._update_power_saver();

        this._on_session_mode_changed(Main.sessionMode);
        this._connection.connect(Main.sessionMode, 'updated',
            () => this._on_session_mode_changed(Main.sessionMode)
        );
    }

    /// Disables the extension.
    ///
    /// This extension needs to use the 'unlock-dialog' session mode in order to change the blur on
    /// the lockscreen. We have kind of two states of enablement for this extension:
    /// - the 'enabled' state, which means that we have created the necessary components (which only
    ///   are js objects) and enabled the lockscreen blur (which means swapping two functions from
    ///   the `UnlockDialog` constructor with our ones;
    /// - the 'user session enabled` mode, which means that we are in the 'enabled' mode AND the user
    ///   session has started, and so we enable all the other components that we created before.
    ///   They stay enabled on the lock screen, except for the panel blur and the window picker.
    /// We switch from one state to the other thanks to `this._on_session_mode_changed`, and we
    /// track wether or not we are in the user mode with `this._user_session_mode_enabled` (because
    /// `this._on_session_mode_changed` might be called multiple times while in the user session
    /// mode, typically when going back from simple lockscreen and not sleep mode).
    disable() {
        if (this._popup_delay_id) {
            GLib.source_remove(this._popup_delay_id);
            this._popup_delay_id = 0;
        }

        this._log("disabling extension...");

        if (this._user_session_mode_enabled)
            this._disable_user_session();

        // these stay active outside of the user session
        this._popup.disable();
        this._lockscreen_blur.disable();
        this._applications_blur.destroy();

        this._panel_blur = null;
        this._dash_to_dock_blur = null;
        this._overview_blur = null;
        this._appfolder_blur = null;
        this._lockscreen_blur = null;
        this._window_list_blur = null;
        this._coverflow_alt_tab_blur = null;
        this._applications_blur = null;
        this._screenshot_blur = null;
        this._popup = null;
        this._power_profile_monitor = null;

        this._shared_backgrounds.destroy();
        this._shared_backgrounds = null;
        this._effects_manager.destroy_all();
        this._effects_manager = null;
        this._pipelines_manager.destroy();
        this._pipelines_manager = null;
        clear_snippets();

        // make sure no settings change can re-enable a component
        this._settings.disconnect_all_settings();

        // disconnect every signal, even those a crashed component could not clean
        this._connections.forEach(connections => connections.disconnect_all());
        this._connections = null;
        this._connection = null;
        disable_system_style();

        delete global.blur_my_shell;

        this._log("extension disabled.");

        this._settings = null;
    }

    /// Enables the components related to the user session (everything except lockscreen blur).
    _enable_user_session() { 
        this._log("changing mode to user session or exiting power saver mode...");
        this._user_session_mode_enabled = true;
        this._applications_blur.enable_service();

        if (!Main.layoutManager._startingUp) {
            this._enable_components();
            return;
        }

        // wait for the shell to be entirely loaded, this should prevent bugs like #136 and #137
        this._startup_complete_id = this._connection.connect(
            Main.layoutManager,
            'startup-complete',
            () => {
                this._startup_complete_id = 0;
                this._popup_delay_id = GLib.timeout_add(
                    GLib.PRIORITY_DEFAULT_IDLE, POPUP_STARTUP_DELAY, () => {
                        this._popup_delay_id = 0;
                        if (!this._paused)
                            this._enable_component(this._popup, this._settings.popup.BLUR);
                        return GLib.SOURCE_REMOVE;
                    }
                );
                this._enable_components();
            }
        );

        // the startup animation shows the overview and the dash, so they are blurred right away
        this._enable_component(this._overview_blur, this._settings.overview.BLUR);
        this._enable_component(this._dash_to_dock_blur, this._settings.dash_to_dock.BLUR);
    }

    /// Disables the components related to the user session (everything except lockscreen blur and
    /// popup blur).
    _disable_user_session() {
        if (this._settings.POWER_SAVER && this._paused) {
            this._log("entering power saver mode...");
        }
        else {
            this._log("disabling user session mode...");
        }

        if (this._startup_complete_id) {
            this._connection.disconnect(Main.layoutManager, this._startup_complete_id);
            this._startup_complete_id = 0;
        }
        this._applications_blur.disable_service();

        this._panel_blur.disable();
        this._dash_to_dock_blur.disable();
        this._overview_blur.disable();
        this._appfolder_blur.disable();
        this._window_list_blur.disable();
        this._coverflow_alt_tab_blur.disable();
        this._applications_blur.disable();
        this._screenshot_blur.disable();

        this._user_session_mode_enabled = false;
    }

    /// The user session components stay enabled on the lock screen, as tearing them down and
    /// rebuilding them would happen right during the lock and unlock animations. Only the panel,
    /// which is shown on the lock screen, and the window picker are turned off there.
    _on_session_mode_changed(session) {
        if (this._paused)
            return;

        if (session.currentMode === 'user' || session.parentMode === 'user') {
            if (!this._user_session_mode_enabled) {
                this._enable_user_session();
                return;
            }
            this._applications_blur.enable_service();
            this._enable_component(this._panel_blur, this._settings.panel.BLUR);
        } else if (session.currentMode === 'unlock-dialog') {
            this._applications_blur.disable_service();
            this._panel_blur.disable();
        }
    }

    /// Enables every component from the user session needed, should be called when the shell is
    /// entirely loaded as the `enable` methods interact with it.
    _enable_components() {
        this._enable_component(this._panel_blur, this._settings.panel.BLUR);
        this._enable_component(this._dash_to_dock_blur, this._settings.dash_to_dock.BLUR);
        this._enable_component(this._overview_blur, this._settings.overview.BLUR);
        this._enable_component(this._appfolder_blur, this._settings.appfolder.BLUR);
        this._enable_component(this._applications_blur, this._settings.applications.BLUR);
        this._enable_component(this._window_list_blur, this._settings.window_list.BLUR);
        this._enable_component(this._coverflow_alt_tab_blur, this._settings.coverflow_alt_tab.BLUR);
        this._enable_component(this._screenshot_blur, this._settings.screenshot.BLUR);
        if (!this._popup_delay_id)
            this._enable_component(this._popup, this._settings.popup.BLUR);

        this._log("all components enabled.");
    }

    _enable_component(component, should_enable) {
        if (should_enable && !component.enabled)
            component.enable();
    }

    _update_power_saver() {
        const paused = this._settings.POWER_SAVER
            && this._power_profile_monitor.power_saver_enabled;
        if (this._paused === paused)
            return;

        this._paused = paused;
        if (paused) {
            this._disable_user_session();
            this._popup.disable();
            this._lockscreen_blur.disable();
            return;
        }

        this._enable_component(this._popup, this._settings.popup.BLUR);
        this._enable_component(this._lockscreen_blur, this._settings.lockscreen.BLUR);
        this._on_session_mode_changed(Main.sessionMode);
    }

    _log(str) {
        if (this._settings.DEBUG)
            console.log(`[Blur my Shell > extension]    ${str}`);
    }
}
