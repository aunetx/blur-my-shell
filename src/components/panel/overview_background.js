import Clutter from 'gi://Clutter';
import { BackgroundManager } from 'resource:///org/gnome/shell/ui/background.js';

import { StaticBlur } from '../../render/static_blur/static_blur.js';

export class PanelOverviewBackground {
    constructor(group, monitor, background, pipelineId) {
        this.monitor = monitor;
        this.sharp = new Clutter.Actor({
            name: 'bms-overview-panel-wallpaper',
            layout_manager: new Clutter.FixedLayout(),
            visible: false,
        });
        group.add_child(this.sharp);
        this.manager = new BackgroundManager({ container: this.sharp, monitorIndex: monitor.index });

        this.layer = new Clutter.Actor({
            name: 'bms-panel-overview-handoff',
            layout_manager: new Clutter.FixedLayout(),
            x_expand: true,
            y_expand: true,
            visible: false,
        });
        this.blurred = new StaticBlur({
            name: 'bms-panel-overview-blurred-wallpaper',
            monitorIndex: monitor.index,
            pipelineId,
            wholeMonitor: true,
        });
        this.layer.add_child(this.blurred);

        background.insert_child_at_index(this.layer, 0);
    }

    update_geometry(background) {
        const [x, y] = background.get_transformed_position();
        const [width, height] = background.get_transformed_size();
        const [local_width, local_height] = background.get_size();
        if (!(width > 0 && height > 0 && local_width > 0 && local_height > 0))
            return false;

        const geometry = [x, y, width, height, local_width, local_height];
        if (this.geometry?.every((value, index) => value === geometry[index]))
            return true;
        this.geometry = geometry;
        this.sharp.set_clip(x, y, width, height);
        const scale_x = local_width / width;
        const scale_y = local_height / height;
        this.blurred.set_position((this.monitor.x - x) * scale_x, (this.monitor.y - y) * scale_y);
        this.blurred.set_scale(scale_x, scale_y);
        return true;
    }

    set_visible(visible) {
        this.sharp.visible = visible;
        this.layer.visible = visible;
    }

    destroy() {
        this.manager.destroy();
        this.sharp.destroy();
        this.layer.destroy();
    }
}
