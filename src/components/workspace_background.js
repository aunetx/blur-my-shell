import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { WorkspaceBackground } from 'resource:///org/gnome/shell/ui/workspace.js';

const workspace_styles = new WeakMap();

export function get_workspace_backgrounds(actor = Main.layoutManager.overviewGroup) {
    if (actor instanceof WorkspaceBackground)
        return [actor];
    return actor.get_children().flatMap(child => get_workspace_backgrounds(child));
}

function get_style_state(background) {
    let state = workspace_styles.get(background);
    if (!state) {
        state = { fragment: '', radius: '', shadow: '', shadow_source: null };
        workspace_styles.set(background, state);
    }
    return state;
}

function get_base_style(background, fragment) {
    const style = background.get_style() ?? '';
    const index = fragment ? style.indexOf(fragment) : -1;
    if (index < 0)
        return style;

    const before = style.slice(0, index);
    const after = style.slice(index + fragment.length);
    // account for declarations of other extensions
    const separator = before && after && fragment.startsWith(';') ? ';' : '';
    return before + separator + after;
}

function apply_style(background, state, base_style) {
    const declarations = [state.radius, state.shadow].filter(Boolean).join(' ');
    const separator = !base_style || /;\s*$/.test(base_style) ? '' : ';';
    state.fragment = declarations ? `${separator} /* Blur my Shell */ ${declarations}` : '';

    const style = (base_style + state.fragment) || null;
    if (background.get_style() !== style)
        background.set_style(style);
    if (!state.fragment && !state.shadow_source)
        workspace_styles.delete(background);
}

export function set_workspace_radius(background, radius) {
    const state = get_style_state(background);
    const base_style = get_base_style(background, state.fragment);
    state.radius = radius === null ? '' : `border-radius: ${radius}px;`;
    apply_style(background, state, base_style);
}

function get_theme_shadow(background, state, base_style, context) {
    const node = background.get_theme_node();
    const parent = node.get_parent();
    const theme = node.get_theme();
    const id = node.get_element_id();
    const classes = node.get_element_classes()?.join(' ');
    const pseudo_classes = node.get_pseudo_classes()?.join(' ');
    const source = [parent, theme, id, classes, pseudo_classes, base_style, context.scaleFactor];
    if (!state.shadow_source?.every((value, index) => value === source[index])) {
        // resolve the theme without the previous frame's inline shadow override
        const base_node = St.ThemeNode.new(context, parent, theme, node.get_element_type(),
            id, classes ?? null, pseudo_classes ?? null, base_style);
        state.theme_shadow = base_node.get_box_shadow();
        state.shadow_source = source;
    }
    return state.theme_shadow;
}

export function set_workspace_shadow_opacity(background, opacity) {
    const state = get_style_state(background);
    const base_style = get_base_style(background, state.fragment);
    state.shadow = '';
    if (opacity === 1) {
        state.shadow_source = null;
        state.theme_shadow = null;
    } else {
        const context = St.ThemeContext.get_for_stage(global.stage);
        const shadow = get_theme_shadow(background, state, base_style, context);
        if (shadow && !shadow.inset) {
            const { red, green, blue, alpha } = shadow.color;
            // St reports lengths with the theme scale already applied
            const lengths = [shadow.xoffset, shadow.yoffset, shadow.blur, shadow.spread]
                .map(length => `${length / context.scaleFactor}px`).join(' ');
            const faded_alpha = Math.round(alpha * opacity) / 255;
            state.shadow = faded_alpha === 0
                ? 'box-shadow: none;'
                : `box-shadow: ${lengths} rgba(${red}, ${green}, ${blue}, ${faded_alpha.toFixed(3)});`;
        }
    }
    apply_style(background, state, base_style);
}
