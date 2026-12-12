import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { is_extension_active } from '../../conveniences/extensions.js';

const COMPIZ_UUID = 'compiz-windows-effect@hermes83.github.com';
const WOBBLY_EFFECT = 'wobbly-compiz-effect';

export function watch_compiz_windows(connections, meta_windows) {
    const wobbling_windows = new Map();
    let update_id = 0;
    let animation_signals = [];

    const stop_updates = () => {
        if (update_id) {
            global.stage.disconnect(update_id);
            update_id = 0;
        }
    };

    const refresh_backdrops = () => {
        for (const [window, previous_capture] of wobbling_windows) {
            const actor = window.get_compositor_private();
            const effect = actor?.get_effect(WOBBLY_EFFECT);
            if (!effect?.enabled) {
                previous_capture?.setDeformEffect(null);
                wobbling_windows.delete(window);
                continue;
            }

            const capture = window.bg_manager?._bms_pipeline.captureEffect;
            if (capture !== previous_capture) {
                previous_capture?.setDeformEffect(null);
                wobbling_windows.set(window, capture);
            }
            capture?.setDeformEffect(effect);

            // Compiz can animate its cached window texture without repainting the children
            // Dirty the window before it paints so the blur captures the current backdrop
            if (window.blur_actor?.mapped)
                actor.queue_redraw();
        }
        if (wobbling_windows.size === 0)
            stop_updates();
    };

    const track = window => {
        if (!window?.get_compositor_private()?.get_effect(WOBBLY_EFFECT)?.enabled)
            return;

        if (!wobbling_windows.has(window))
            wobbling_windows.set(window, null);
        if (!update_id)
            update_id = global.stage.connect('before-update', refresh_backdrops);
    };

    const stop = () => {
        stop_updates();
        for (const capture of wobbling_windows.values())
            capture?.setDeformEffect(null);
        wobbling_windows.clear();
        for (const [object, id] of animation_signals)
            object.disconnect(id);
        animation_signals = [];
    };

    const sync = () => {
        if (!is_extension_active(COMPIZ_UUID)) {
            stop();
        } else if (animation_signals.length === 0) {
            animation_signals = [
                [global.display, global.display.connect_after('grab-op-begin',
                    (_, window) => track(window))],
                ...['size-change', 'size-changed'].map(signal => [
                    global.window_manager,
                    global.window_manager.connect_after(signal, (_, actor) => track(actor?.meta_window)),
                ]),
            ];
            meta_windows.forEach(track);
        }
    };

    const state_id = connections.connect(Main.extensionManager, 'extension-state-changed',
        (_, extension) => {
            if (extension.uuid === COMPIZ_UUID)
                sync();
        });
    sync();

    return () => {
        connections.disconnect(Main.extensionManager, state_id);
        stop();
    };
}
