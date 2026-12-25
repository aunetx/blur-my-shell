import { Settings } from './settings.js';
import { KEYS, DEPRECATED_KEYS, POPUP_CORNER_RADIUS_KEYS } from './keys.js';
import { unpack_pipelines } from './pipeline_settings.js';

export const CURRENT_SETTINGS_VERSION = 15;

const LEGACY_POPUP_CORNER_DEFAULTS = {
    'screenshot-corner-radius': 36,
    'notification-corner-radius': 18,
    'resize-popup-corner-radius': 12,
};

const LEGACY_DYNAMIC_COMPONENTS = [
    { name: 'appfolder', supports_static: false },
    { name: 'panel', supports_static: true },
    { name: 'dash-to-dock', supports_static: true },
    { name: 'applications', supports_static: true },
    { name: 'window-list', supports_static: false },
    { name: 'popup', supports_static: true },
];

function remove_manual_corner_effects(pipelines) {
    let changed = false;
    Object.values(pipelines).forEach(pipeline => {
        const effects = pipeline.effects.filter(effect => effect.type !== 'corner');
        if (effects.length !== pipeline.effects.length) {
            pipeline.effects = effects;
            changed = true;
        }
    });

    return changed;
}

function remove_refraction_corner_params(pipelines) {
    let changed = false;
    Object.values(pipelines).forEach(pipeline =>
        pipeline.effects.forEach(effect => {
            if (effect.type !== 'refraction' || !('corner_radius' in (effect.params ?? {})))
                return;

            delete effect.params.corner_radius;
            changed = true;
        })
    );

    return changed;
}

function param_equal(value, expected) {
    if (!Array.isArray(expected))
        return Object.is(value, expected);

    return Array.isArray(value)
        && value.length === expected.length
        && expected.every((component, i) => Object.is(value[i], component));
}

function params_equal(params, expected) {
    const keys = Object.keys(params ?? {});
    const expected_keys = Object.keys(expected);
    return keys.length === expected_keys.length
        && expected_keys.every(key => param_equal(params[key], expected[key]));
}

function is_stock_default_rounded(pipeline) {
    if (pipeline?.name !== 'Default rounded' || pipeline.effects?.length !== 2)
        return false;

    const [blur, corner] = pipeline.effects;
    const stock_native_blur = blur.type === 'native_static_gaussian_blur'
        && params_equal(blur.params, { radius: 30, brightness: 0.6 });
    const stock_kawase_blur = blur.type === 'dual_kawase_blur'
        && params_equal(blur.params, { unscaled_radius: 30, brightness: 0.6 });
    const stock_blur = blur.id === 'effect_000000000001'
        && (stock_native_blur || stock_kawase_blur);
    const stock_corner = corner.type === 'corner'
        && corner.id === 'effect_000000000002'
        && params_equal(corner.params, { radius: 24 });

    return stock_blur && stock_corner;
}

function is_overlay_default_light(pipeline) {
    if (pipeline?.name !== 'Default (Light mode)' || pipeline.effects?.length !== 2)
        return false;

    const [blur, color] = pipeline.effects;
    const stock_blur = blur.type === 'dual_kawase_blur'
        && blur.id === 'effect_default_light_blur'
        && params_equal(blur.params, { unscaled_radius: 30, brightness: 1 });
    const stock_color = color.type === 'color'
        && color.id === 'effect_default_light_color'
        && params_equal(color.params, { color: [1, 1, 1, 0.5], blend_mode: 3 });

    return stock_blur && stock_color;
}

function is_matching_dynamic_pipeline(pipeline, radius, brightness) {
    if (pipeline?.effects?.length !== 1)
        return false;

    const [effect] = pipeline.effects;
    return effect.type === 'dual_kawase_blur'
        && params_equal(effect.params, {
            unscaled_radius: radius,
            brightness,
        });
}

function has_user_value(settings, keys) {
    return keys.some(key => settings.get_user_value(key) !== null);
}

function next_migrated_pipeline_id(pipelines) {
    const base = 'pipeline_migrated_dynamic_blur';
    let index = 1;
    let id = base;
    while (Object.hasOwn(pipelines, id)) {
        index++;
        id = `${base}_${index}`;
    }
    return { id, index };
}

function migrate_dynamic_blur_pipelines(
    pipelines,
    preferences,
    deprecated_preferences,
    old_version
) {
    const assignments = [];
    let changed = false;

    LEGACY_DYNAMIC_COMPONENTS.forEach(({ name, supports_static }) => {
        const property = name.replaceAll('-', '_');
        const component = preferences[property];
        const legacy = deprecated_preferences[property];
        if (!component.BLUR || (supports_static && component.STATIC_BLUR))
            return;

        const use_global = old_version < 2
            && 'CUSTOMIZE' in legacy
            && !legacy.CUSTOMIZE;
        const legacy_settings = use_global ? deprecated_preferences.settings : legacy.settings;
        if (!has_user_value(legacy_settings, ['sigma', 'brightness']))
            return;

        const sigma = use_global ? deprecated_preferences.SIGMA : legacy.SIGMA;
        const brightness = use_global
            ? deprecated_preferences.BRIGHTNESS
            : legacy.BRIGHTNESS;
        const radius = Math.max(0, Math.min(100, sigma * 2));
        const clamped_brightness = Math.max(0, Math.min(1, brightness));

        let pipeline_id = Object.keys(pipelines).find(id =>
            is_matching_dynamic_pipeline(
                pipelines[id],
                radius,
                clamped_brightness
            )
        );

        if (!pipeline_id) {
            const { id, index } = next_migrated_pipeline_id(pipelines);
            pipeline_id = id;
            pipelines[pipeline_id] = {
                name: index === 1
                    ? 'Migrated dynamic blur'
                    : `Migrated dynamic blur ${index}`,
                effects: [{
                    type: 'dual_kawase_blur',
                    id: 'effect_migrated_dynamic_blur',
                    params: {
                        unscaled_radius: radius,
                        brightness: clamped_brightness,
                    },
                }],
            };
            changed = true;
        }

        assignments.push({ name, pipeline_id });
    });

    return { assignments, changed };
}

function pipeline_components(preferences) {
    return preferences.keys
        .filter(bundle => bundle.schemas.some(key => key.name === 'pipeline'))
        .map(bundle => preferences[bundle.component.replaceAll('-', '_')]);
}

function queue_pipeline_references(preferences, assignments, from, to) {
    pipeline_components(preferences).forEach(component => {
        if (component.PIPELINE === from && !assignments.has(component))
            assignments.set(component, to);
    });
}

function queue_missing_pipeline_references(preferences, assignments, pipelines) {
    pipeline_components(preferences).forEach(component => {
        const pipeline_id = assignments.get(component) ?? component.PIPELINE;
        if (!Object.hasOwn(pipelines, pipeline_id))
            assignments.set(component, 'pipeline_default');
    });
}

function update_native_static_radius(pipelines) {
    let changed = false;
    Object.values(pipelines).forEach(pipeline =>
        pipeline.effects.forEach(effect => {
            if (
                effect.type !== 'native_static_gaussian_blur'
                || !effect.params
                || !('radius' in effect.params)
            )
                return;

            if (!('unscaled_radius' in effect.params))
                effect.params.unscaled_radius = effect.params.radius;
            delete effect.params.radius;
            changed = true;
        })
    );

    return changed;
}

function consolidate_blur_effects(pipelines) {
    let changed = false;
    Object.values(pipelines).forEach(pipeline =>
        pipeline.effects.forEach(effect => {
            if (![
                'native_static_gaussian_blur',
                'gaussian_blur',
                'monte_carlo_blur',
            ].includes(effect.type))
                return;

            const old_type = effect.type;
            const params = effect.params ?? {};
            const radius = params.unscaled_radius
                ?? (old_type === 'monte_carlo_blur' ? (params.radius ?? 3) * 10 : params.radius)
                ?? 30;

            effect.type = 'dual_kawase_blur';
            effect.params = {
                unscaled_radius: Math.max(0, Math.min(100, radius)),
                brightness: params.brightness ?? 0.6,
            };
            changed = true;
        })
    );

    return changed;
}

function pipeline_preset_add(pipelines, gsettings, pipeline_ids) {
    const stock_pipelines = unpack_pipelines(
        gsettings.get_default_value('pipelines')
    );
    let changed = false;

    for (const pipeline_id of pipeline_ids) {
        if (Object.hasOwn(pipelines, pipeline_id))
            continue;

        pipelines[pipeline_id] = stock_pipelines[pipeline_id];
        changed = true;
    }

    return changed;
}

function migrate_default_light_blend_mode(pipelines, gsettings) {
    if (!is_overlay_default_light(pipelines.pipeline_default_light))
        return false;

    pipelines.pipeline_default_light = unpack_pipelines(
        gsettings.get_default_value('pipelines')
    ).pipeline_default_light;
    return true;
}

function migrate_overview_component_style(preferences) {
    const overview = preferences.overview;
    if (overview.settings.get_user_value('override-overview-component-style') !== null)
        return;

    const old_style = overview.settings.get_user_value('style-components');
    if (old_style === null) {
        overview.OVERRIDE_OVERVIEW_COMPONENT_STYLE = true;
        overview.STYLE_COMPONENTS = 3;
        return;
    }

    const style = overview.STYLE_COMPONENTS;
    overview.OVERRIDE_OVERVIEW_COMPONENT_STYLE = style !== 0;
    overview.STYLE_COMPONENTS = [3, 0, 1, 2, 3][style] ?? 3;
}

function migrate_panel_contrast(preferences, style_panel) {
    const panel = preferences.panel;
    if (panel.settings.get_user_value('contrast-panel') !== null)
        return;

    panel.CONTRAST_PANEL = style_panel === 2;
}

function is_stock_default(pipeline) {
    if (pipeline.name !== 'Default' || pipeline.effects.length !== 1)
        return false;

    const [blur] = pipeline.effects;
    return blur.type === 'dual_kawase_blur'
        && blur.id === 'effect_000000000000'
        && params_equal(blur.params, { unscaled_radius: 30, brightness: 0.6 });
}

function keep_chosen_pipelines(preferences, pipelines) {
    const stock_default = is_stock_default(pipelines.pipeline_default);
    pipeline_components(preferences).forEach(component => {
        const settings = component.settings;
        if (settings.get_user_value('pipeline-auto-mode') === null
            && settings.get_user_value('pipeline') !== null
            && !(stock_default && component.PIPELINE === 'pipeline_default'))
            component.PIPELINE_AUTO_MODE = false;
    });
}

export function update_from_old_settings(gsettings) {
    const preferences = new Settings(KEYS, gsettings);
    const old_version = preferences.settings.get_int('settings-version');

    if (old_version >= CURRENT_SETTINGS_VERSION)
        return;

    const pipelines = preferences.PIPELINES;
    if (preferences.has_invalid_value('general', 'pipelines')) {
        console.warn(
            '[Blur my Shell > settings]     settings migration skipped because pipelines are invalid'
        );
        return;
    }

    const deprecated_preferences = new Settings(DEPRECATED_KEYS, gsettings);
    const collapse_default_rounded = old_version < 5
        && is_stock_default_rounded(pipelines.pipeline_default_rounded);
    const pipeline_assignments = new Map();

    if (old_version < 2) {
        preferences.dash_to_dock.BLUR = true;
        preferences.dash_to_dock.STATIC_BLUR = true;
        preferences.dash_to_dock.STYLE_DASH_TO_DOCK = 0;
    }

    let pipelines_changed = false;
    if (old_version < 3)
        pipelines_changed = update_native_static_radius(pipelines) || pipelines_changed;

    if (old_version < 4) {
        pipelines_changed = consolidate_blur_effects(pipelines) || pipelines_changed;
        const migration = migrate_dynamic_blur_pipelines(
            pipelines,
            preferences,
            deprecated_preferences,
            old_version
        );
        pipelines_changed = migration.changed || pipelines_changed;
        migration.assignments.forEach(({ name, pipeline_id }) =>
            pipeline_assignments.set(preferences[name.replaceAll('-', '_')], pipeline_id)
        );
    }

    if (old_version < 5)
        pipelines_changed = remove_manual_corner_effects(pipelines) || pipelines_changed;

    if (old_version < 6)
        pipelines_changed = remove_refraction_corner_params(pipelines) || pipelines_changed;

    if (collapse_default_rounded) {
        queue_pipeline_references(
            preferences,
            pipeline_assignments,
            'pipeline_default_rounded',
            'pipeline_default'
        );
        delete pipelines.pipeline_default_rounded;
        pipelines_changed = true;
    }

    if (old_version < 7)
        queue_missing_pipeline_references(preferences, pipeline_assignments, pipelines);

    if (old_version < 8) {
        pipelines_changed = pipeline_preset_add(pipelines, gsettings, [
            'pipeline_liquid_glass',
            'pipeline_vapor_glass',
            'pipeline_classic_light_background',
            'pipeline_classic_dark_background',
        ]) || pipelines_changed;
    }

    if (old_version < 9) {
        pipelines_changed = pipeline_preset_add(pipelines, gsettings, [
            'pipeline_default_light',
        ]) || pipelines_changed;
    }

    // the screenshot panel used to share the corner radius of quick settings
    if (old_version < 10) {
        const popup = preferences.popup.settings;
        const saved_radius = popup.get_user_value('quick-settings-corner-radius');
        if (saved_radius && !popup.get_user_value('screenshot-corner-radius'))
            popup.set_value('screenshot-corner-radius', saved_radius);
    }

    if (old_version < 11)
        pipelines_changed = pipeline_preset_add(pipelines, gsettings, [
            'pipeline_backdrop',
        ]) || pipelines_changed;

    if (old_version < 14)
        pipelines_changed = migrate_default_light_blend_mode(pipelines, gsettings) || pipelines_changed;

    if (old_version < 15)
        pipelines_changed = pipeline_preset_add(pipelines, gsettings, [
            'pipeline_dock',
            'pipeline_dock_light',
        ]) || pipelines_changed;

    if (old_version < 12) {
        migrate_overview_component_style(preferences);

        const folder_style = preferences.appfolder.settings.get_user_value('style-dialogs');
        if (folder_style !== null) {
            const style = folder_style.get_int32();
            preferences.appfolder.OVERRIDE_BACKGROUND = style !== 0;
            preferences.appfolder.STYLE_DIALOGS = [2, 2, 0, 1, 2][style] ?? 2;
        }

        const old_panel_style = deprecated_preferences.panel.STYLE_PANEL;
        const panel_style = [3, 0, 1, 2, 3][old_panel_style] ?? 3;
        migrate_panel_contrast(preferences, panel_style);

        const dock_style = preferences.dash_to_dock.settings.get_user_value('style-dash-to-dock');
        if (dock_style !== null)
            preferences.dash_to_dock.STYLE_DASH_TO_DOCK = [2, 0, 1, 2][dock_style.get_int32()] ?? 2;

        const popup_style = preferences.popup.settings.get_user_value('style-popup');
        if (popup_style !== null)
            preferences.popup.STYLE_POPUP = [2, 0, 1, 2][popup_style.get_int32()] ?? 2;
    }

    pipeline_assignments.forEach((pipeline_id, component) => {
        if (component.PIPELINE !== pipeline_id)
            component.PIPELINE = pipeline_id;
    });

    if (old_version < 12)
        keep_chosen_pipelines(preferences, pipelines);

    if (pipelines_changed && !preferences.set_pipelines(pipelines)) {
        console.warn(
            '[Blur my Shell > settings]     pipelines could not be saved; '
            + 'settings migration will retry'
        );
        return;
    }

    if (old_version < 13) {
        const popup = preferences.popup.settings;
        const has_custom_corners = ['rounded-corners', ...POPUP_CORNER_RADIUS_KEYS].some(key => {
            const saved = popup.get_user_value(key);
            const old_default = LEGACY_POPUP_CORNER_DEFAULTS[key] ?? popup.get_default_value(key).unpack();
            return saved !== null && saved.unpack() !== old_default;
        });
        if (has_custom_corners && popup.get_user_value('override-corner-radii') === null)
            preferences.popup.OVERRIDE_CORNER_RADII = true;
    }

    preferences.settings.set_int('settings-version', CURRENT_SETTINGS_VERSION);
    if (old_version < 4)
        deprecated_preferences.reset();
}
