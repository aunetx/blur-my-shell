import Adw from 'gi://Adw';

import { add_pause_banner } from './pause_banner.js';

export function create_subpage(title, content, pause_banner) {
    const toolbar = new Adw.ToolbarView({ content });
    toolbar.add_top_bar(new Adw.HeaderBar());
    add_pause_banner(toolbar, pause_banner);
    return new Adw.NavigationPage({ title, child: toolbar });
}
