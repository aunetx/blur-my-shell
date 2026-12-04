import { Type } from './settings.js';

export const AppFolderBlurMode = {
    FOLDER_ONLY: 0,
    FOLDER_AND_BACKDROP: 1,
    BACKDROP_ONLY: 2,
};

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
            { type: Type.I, name: "style-dialogs" },
            { type: Type.I, name: "blur-mode" },
            { type: Type.B, name: "blur-behind-folders" },
            { type: Type.S, name: "pipeline-backdrop" },
            { type: Type.B, name: "pipeline-backdrop-auto-mode" },
            { type: Type.S, name: "pipeline-backdrop-light" },
            { type: Type.S, name: "pipeline-backdrop-dark" },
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
            { type: Type.I, name: "style-panel" },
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
            { type: Type.I, name: "corner-radius" },
            { type: Type.I, name: "rounded-corners" },
            { type: Type.I, name: "menu-corner-radius" },
            { type: Type.I, name: "candidate-corner-radius" },
            { type: Type.I, name: "quick-settings-corner-radius" },
            { type: Type.I, name: "screenshot-corner-radius" },
            { type: Type.I, name: "submenu-corner-radius" },
            { type: Type.I, name: "calendar-corner-radius" },
            { type: Type.I, name: "notification-corner-radius" },
            { type: Type.I, name: "osd-corner-radius" },
            { type: Type.I, name: "osd-window-corner-radius" },
            { type: Type.I, name: "resize-popup-corner-radius" },
            { type: Type.I, name: "dialog-corner-radius" },
            { type: Type.I, name: "osk-corner-radius" },
            { type: Type.B, name: "override-background" },
            { type: Type.B, name: "preserve-shell-theme" },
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
