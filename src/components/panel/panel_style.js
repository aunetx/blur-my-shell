import { is_light_style } from '../../conveniences/style.js';
import { getRoundedCorners } from '../../render/corner_policy.js';

const CONTRASTED_PANEL_STYLE = "contrasted-panel";

const GRADIENT_PANEL_STYLES = [
    "gradient-panel",
    "gradient-panel-reverse"
];

export const TRANSPARENT_PANEL_STYLE = "transparent-panel";
const OVERVIEW_TRANSITION_STYLE = 'bms-panel-overview-transition';

export function panel_style(settings) {
    return settings.panel.CONTRAST_PANEL
        ? CONTRASTED_PANEL_STYLE
        : TRANSPARENT_PANEL_STYLE;
}

/// The panel style, or a transparent panel while the blur is removed in the overview.
export function overview_aware_style(settings, in_overview) {
    return settings.panel.UNBLUR_IN_OVERVIEW && in_overview
        ? TRANSPARENT_PANEL_STYLE
        : panel_style(settings);
}

/// The style of a panel whose blur is hidden because no window is near it.
export function unblurred_style(settings, in_overview) {
    const gradient_style = GRADIENT_PANEL_STYLES[settings.panel.GRADIENT_PANEL_MODE];
    if (settings.panel.GRADIENT_PANEL) {
        if (!in_overview)
            return gradient_style;
        return settings.panel.UNBLUR_IN_OVERVIEW ? TRANSPARENT_PANEL_STYLE : gradient_style;
    }
    return !settings.panel.UNBLUR_IN_OVERVIEW && in_overview
        ? panel_style(settings)
        : TRANSPARENT_PANEL_STYLE;
}

/// What the panel does when a window comes near it.
export const ProximityMode = {
    /// transparent, blurred near a window
    BLUR: 0,
    /// blurred, given back its theme background near a window
    BACKGROUND: 1,
    /// transparent, given back its theme background near a window
    TRANSPARENT: 2,
};

/// The proximity mode in use, or null if the panel does not change near windows.
export function proximity_mode(settings) {
    const panel = settings.panel;
    if (!panel.OVERRIDE_BACKGROUND || !panel.OVERRIDE_BACKGROUND_DYNAMICALLY)
        return null;
    return panel.OVERRIDE_BACKGROUND_DYNAMICALLY_MODE;
}

/// Whether the panel is left without blur when no window is near it.
export function unblurred_away_from_windows(settings) {
    const mode = proximity_mode(settings);
    return mode === ProximityMode.BLUR || mode === ProximityMode.TRANSPARENT;
}

/// Whether the blur is hidden, out of the overview, given whether no window is near the panel.
export function hides_blur(settings, should_override) {
    const mode = proximity_mode(settings);
    return (mode === ProximityMode.BLUR && should_override) || mode === ProximityMode.TRANSPARENT;
}

/// Changes the panel style at the pace of the overview animation while it lasts.
export function set_overview_transition(actors, overview_transition) {
    if (overview_transition)
        actors.widgets.panel.add_style_class_name(OVERVIEW_TRANSITION_STYLE);
    else
        actors.widgets.panel.remove_style_class_name(OVERVIEW_TRANSITION_STYLE);
}

export function panel_corners_follow_proximity(settings) {
    const panel = settings.panel;
    return panel.OVERRIDE_BACKGROUND
        && panel.NO_CORNER_ON_PROXIMITY
        && panel.ROUNDED_CORNERS !== 3;
}

export function set_panel_style_class(actors, target_class, settings, should_override = actors.should_override) {
    const panel = actors.widgets.panel;
    // the gradient is drawn by its own actor, behind a transparent panel
    const gradient = GRADIENT_PANEL_STYLES.includes(target_class);
    let target_classes = [target_class];
    if (target_class === CONTRASTED_PANEL_STYLE)
        target_classes = [TRANSPARENT_PANEL_STYLE, target_class];
    else if (gradient)
        target_classes = [TRANSPARENT_PANEL_STYLE];

    actors.gradient?.set_shown(gradient, target_class === GRADIENT_PANEL_STYLES[1]);

    [TRANSPARENT_PANEL_STYLE, CONTRASTED_PANEL_STYLE].forEach(style => {
        if (!target_classes.includes(style))
            panel.remove_style_class_name(style);
    });

    target_classes.filter(Boolean).forEach(style => {
        if (!panel.has_style_class_name(style))
            panel.add_style_class_name(style);
    });

    actors.last_target_class = target_class;
    update_panel_border_radius(actors, target_class, settings, should_override);
}

export function update_panel_border_radius(actors, target_class, settings, should_override = actors.should_override) {
    const panel = actors.widgets.panel;

    const should_round = settings.panel.OVERRIDE_BACKGROUND
        && (panel_corners_follow_proximity(settings)
            ? should_override
            : !!target_class);

    let top = 0;
    let bottom = 0;
    if (should_round) {
        const radius = settings.panel.CORNER_RADIUS;
        const panel_height = panel.get_height();
        const max_radius = panel_height > 0 ? Math.floor(panel_height / 2) : radius;
        const clamped_radius = Math.min(radius, max_radius);

        const corners = getRoundedCorners(settings.panel.ROUNDED_CORNERS);
        top = corners.corners_top ? clamped_radius : 0;
        bottom = corners.corners_bottom ? clamped_radius : 0;
    }

    actors.gradient?.set_corners(top, bottom);

    const new_radius_style = should_round
        ? `border-radius: ${top}px ${top}px ${bottom}px ${bottom}px;`
        : null;

    const others = (panel.get_style() ?? '').replace(actors.radius_style ?? '', '').replace(/[\s;]+$/, '');
    actors.radius_style = new_radius_style;
    const target_style = [others, new_radius_style].filter(Boolean).join('; ') || null;
    if (panel.get_style() === target_style)
        return;
    panel.set_style(target_style);
}

export function update_light_text(actors_list, enabled, override_background, match_theme_in_overview, in_overview) {
    const show_overview_class = match_theme_in_overview && in_overview && is_light_style();

    actors_list.forEach(actors => {
        const panel_box = actors.widgets.panel_box;
        // a panel given back its theme style near a window must keep the theme's text color
        const has_theme_style = override_background && !actors.last_target_class;
        if (enabled && !has_theme_style)
            panel_box.add_style_class_name("panel-light-text");
        else
            panel_box.remove_style_class_name("panel-light-text");

        if (show_overview_class)
            panel_box.add_style_class_name("bms-panel-overview-light-theme");
        else
            panel_box.remove_style_class_name("bms-panel-overview-light-theme");
    });
}
