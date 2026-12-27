import { Type } from './settings.js';

export const POPUP_CORNER_RADIUS_KEYS = [
    'menu-corner-radius',
    'candidate-corner-radius',
    'quick-settings-corner-radius',
    'screenshot-corner-radius',
    'submenu-corner-radius',
    'calendar-corner-radius',
    'notification-corner-radius',
    'osd-corner-radius',
    'osd-window-corner-radius',
    'resize-popup-corner-radius',
    'dialog-corner-radius',
    'osk-corner-radius',
    'corner-radius',
];

// This lists the preferences keys
export const KEYS = [
    {
        component: "general", schemas: [
            { type: Type.PIPELINES, name: "pipelines" },
            { type: Type.B, name: "debug" },
            { type: Type.B, name: "power-saver" },
        ]
    },
    {
        component: "overview", schemas: [
            { type: Type.B, name: "blur" },
            { type: Type.S, name: "pipeline" },
            { type: Type.B, name: "pipeline-auto-mode" },
            { type: Type.S, name: "pipeline-light" },
            { type: Type.S, name: "pipeline-dark" },
            { type: Type.B, name: "override-overview-component-style" },
            { type: Type.I, name: "style-components" },
            { type: Type.I, name: "workspace-corner-radius" },
        ]
    },
    {
        component: "appfolder", schemas: [
            { type: Type.B, name: "blur" },
            { type: Type.S, name: "pipeline" },
            { type: Type.B, name: "pipeline-auto-mode" },
            { type: Type.S, name: "pipeline-light" },
            { type: Type.S, name: "pipeline-dark" },
            { type: Type.B, name: "override-background" },
            { type: Type.I, name: "style-dialogs" },
            { type: Type.B, name: "blur-behind-folders" },
            { type: Type.S, name: "pipeline-backdrop" },
        ]
    },
    {
        component: "panel", schemas: [
            { type: Type.B, name: "blur" },
            { type: Type.B, name: "static-blur" },
            { type: Type.S, name: "pipeline" },
            { type: Type.B, name: "pipeline-auto-mode" },
            { type: Type.S, name: "pipeline-light" },
            { type: Type.S, name: "pipeline-dark" },
            { type: Type.I, name: "corner-radius" },
            { type: Type.I, name: "rounded-corners" },
            { type: Type.B, name: "no-corner-on-proximity" },
            { type: Type.B, name: "unblur-in-overview" },
            { type: Type.B, name: "force-light-text" },
            { type: Type.B, name: "match-theme-in-overview" },
            { type: Type.B, name: "override-background" },
            { type: Type.B, name: "contrast-panel" },
            { type: Type.B, name: "override-background-dynamically" },
            { type: Type.I, name: "override-background-dynamically-mode" },
            { type: Type.B, name: "gradient-panel" },
            { type: Type.I, name: "gradient-panel-mode" },
        ]
    },
    {
        component: "dash-to-dock", schemas: [
            { type: Type.B, name: "blur" },
            { type: Type.B, name: "static-blur" },
            { type: Type.S, name: "pipeline" },
            { type: Type.B, name: "pipeline-auto-mode" },
            { type: Type.S, name: "pipeline-light" },
            { type: Type.S, name: "pipeline-dark" },
            { type: Type.B, name: "unblur-in-overview" },
            { type: Type.B, name: "override-background" },
            { type: Type.B, name: "show-border" },
            { type: Type.I, name: "style-dash-to-dock" },
        ]
    },
    {
        component: "applications", schemas: [
            { type: Type.B, name: "blur" },
            { type: Type.B, name: "static-blur" },
            { type: Type.S, name: "pipeline" },
            { type: Type.B, name: "pipeline-auto-mode" },
            { type: Type.S, name: "pipeline-light" },
            { type: Type.S, name: "pipeline-dark" },
            { type: Type.I, name: "corner-radius" },
            { type: Type.I, name: "rounded-corners" },
            { type: Type.B, name: "corner-when-maximized" },
            { type: Type.I, name: "opacity" },
            { type: Type.B, name: "dynamic-opacity" },
            { type: Type.B, name: "opaque-when-above" },
            { type: Type.B, name: "opaque-when-playing-video" },
            { type: Type.B, name: "blur-on-overview" },
            { type: Type.B, name: "unblur-when-fullscreen" },
            { type: Type.B, name: "blur-menus" },
            { type: Type.I, name: "menu-corner-radius" },
            { type: Type.B, name: "enable-all" },
            { type: Type.AS, name: "whitelist" },
            { type: Type.AS, name: "blacklist" },
        ]
    },
    {
        component: "lockscreen", schemas: [
            { type: Type.B, name: "blur" },
            { type: Type.S, name: "pipeline" },
            { type: Type.B, name: "pipeline-auto-mode" },
            { type: Type.S, name: "pipeline-light" },
            { type: Type.S, name: "pipeline-dark" },
        ]
    },
    {
        component: "window-list", schemas: [
            { type: Type.B, name: "blur" },
            { type: Type.S, name: "pipeline" },
            { type: Type.B, name: "pipeline-auto-mode" },
            { type: Type.S, name: "pipeline-light" },
            { type: Type.S, name: "pipeline-dark" },
        ]
    },
    {
        component: "coverflow-alt-tab", schemas: [
            { type: Type.B, name: "blur" },
            { type: Type.S, name: "pipeline" },
            { type: Type.B, name: "pipeline-auto-mode" },
            { type: Type.S, name: "pipeline-light" },
            { type: Type.S, name: "pipeline-dark" },
        ]
    },
    {
        component: "screenshot", schemas: [
            { type: Type.B, name: "blur" },
            { type: Type.S, name: "pipeline" },
            { type: Type.B, name: "pipeline-auto-mode" },
            { type: Type.S, name: "pipeline-light" },
            { type: Type.S, name: "pipeline-dark" },
        ]
    },
    {
        component: "popup", schemas: [
            { type: Type.B, name: "blur" },
            { type: Type.B, name: "static-blur" },
            { type: Type.S, name: "pipeline" },
            { type: Type.B, name: "pipeline-auto-mode" },
            { type: Type.S, name: "pipeline-light" },
            { type: Type.S, name: "pipeline-dark" },
            { type: Type.B, name: "override-corner-radii" },
            { type: Type.I, name: "rounded-corners" },
            ...POPUP_CORNER_RADIUS_KEYS.map(name => ({ type: Type.I, name })),
            { type: Type.B, name: "override-background" },
            { type: Type.B, name: "preserve-shell-theme" },
            { type: Type.B, name: "show-border" },
            { type: Type.B, name: "show-shadow" },
            { type: Type.I, name: "style-popup" },
            { type: Type.B, name: "blur-behind-dialogs" },
            { type: Type.S, name: "pipeline-dialog-backdrop" },
            { type: Type.B, name: "blur-menus" },
            { type: Type.B, name: "blur-candidates" },
            { type: Type.B, name: "blur-quick-settings" },
            { type: Type.B, name: "blur-submenus" },
            { type: Type.B, name: "blur-screenshot" },
            { type: Type.B, name: "blur-calendar" },
            { type: Type.B, name: "blur-notifications" },
            { type: Type.B, name: "blur-switchers" },
            { type: Type.B, name: "blur-osds" },
            { type: Type.B, name: "blur-resize-popups" },
            { type: Type.B, name: "blur-dialogs" },
            { type: Type.B, name: "blur-keyboard" },
        ]
    },
    {
        component: "dash-to-panel", schemas: [
            { type: Type.B, name: "blur-original-panel" },
        ]
    },
];


// This lists the deprecated preferences keys
export const DEPRECATED_KEYS = [
    {
        component: "general", schemas: [
            { type: Type.I, name: "sigma" },
            { type: Type.D, name: "brightness" },
        ]
    },
    {
        component: "appfolder", schemas: [
            { type: Type.B, name: "customize" },
            { type: Type.I, name: "sigma" },
            { type: Type.D, name: "brightness" },
        ]
    },
    {
        component: "panel", schemas: [
            { type: Type.B, name: "customize" },
            { type: Type.I, name: "sigma" },
            { type: Type.D, name: "brightness" },
            { type: Type.I, name: "style-panel" },
        ]
    },
    {
        component: "dash-to-dock", schemas: [
            { type: Type.B, name: "customize" },
            { type: Type.I, name: "sigma" },
            { type: Type.D, name: "brightness" },
        ]
    },
    {
        component: "applications", schemas: [
            { type: Type.B, name: "customize" },
            { type: Type.I, name: "sigma" },
            { type: Type.D, name: "brightness" },
        ]
    },
    {
        component: "window-list", schemas: [
            { type: Type.B, name: "customize" },
            { type: Type.I, name: "sigma" },
            { type: Type.D, name: "brightness" },
        ]
    },
    {
        component: "popup", schemas: [
            { type: Type.I, name: "sigma" },
            { type: Type.D, name: "brightness" },
        ]
    },
];
