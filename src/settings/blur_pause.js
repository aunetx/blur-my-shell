export const PauseTile = {
    HIDDEN: 'hidden',
    UNPAUSED: 'unpaused',
    PAUSED: 'paused',
};

export function get_blur_pause(settings, power_profile_monitor) {
    return {
        manual: settings.QUICK_SETTINGS_PAUSE === PauseTile.PAUSED,
        power_saver: settings.POWER_SAVER && power_profile_monitor.power_saver_enabled,
    };
}
