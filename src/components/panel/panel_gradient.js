import Clutter from 'gi://Clutter';
import St from 'gi://St';
import Cairo from 'cairo';

// how dark the gradient is at the edge of the screen
const MAX_ALPHA = 0.55;
// the easing of the gradient, as a CSS cubic-bezier: it fades quickly near the screen edge, then
// slows down into a flat tail, as a gradient that stops with a slope is seen as a line
const EASING = [0.2, 0.3, 0.6, 1];
// color stops approximating the eased curve
const STOPS = 32;
const FADE_TIME = 250;

/// Evaluates a CSS cubic-bezier easing at `x`.
function cubic_bezier([x1, y1, x2, y2], x) {
    const at = (s, p1, p2) => 3 * (1 - s) ** 2 * s * p1 + 3 * (1 - s) * s ** 2 * p2 + s ** 3;
    let low = 0, high = 1;
    for (let i = 0; i < 30; i++) {
        const s = (low + high) / 2;
        if (at(s, x1, x2) < x)
            low = s;
        else
            high = s;
    }
    return at((low + high) / 2, y1, y2);
}

/// The darkness of the gradient at `t`, from 0 at the screen edge to 1 at the other side of the
/// panel.
function gradient_alpha(t) {
    return MAX_ALPHA * (1 - cubic_bezier(EASING, t));
}

/// A dark gradient drawn behind a transparent panel, to keep its text readable on any wallpaper.
export class PanelGradient {
    constructor(panel_box) {
        // like the blur, the gradient lives in a group that takes no space in the panel box
        this.group = new Clutter.Actor({
            name: 'bms-panel-gradient-group', width: 0, height: 0,
        });
        this.area = new St.DrawingArea({
            name: 'bms-panel-gradient', opacity: 0, visible: false,
        });
        this.group.add_child(this.area);

        this.reverse = false;
        this.corners = [0, 0];
        this.shown = false;
        this.destroyed = false;

        this.area.connect('repaint', area => this._repaint(area));
        this.group.connect('destroy', () => this.destroyed = true);
        // above the blur, below the panel
        panel_box.insert_child_at_index(this.group, 1);
    }

    set_geometry(x, y, width, height) {
        if (this.destroyed)
            return;
        this.area.set_position(x, y);
        if (this.area.width !== width || this.area.height !== height) {
            this.area.set_size(width, height);
            this.area.queue_repaint();
        }
    }

    /// Rounds the gradient like the panel, `top` and `bottom` being the radius of its corners.
    set_corners(top, bottom) {
        if (this.destroyed || (this.corners[0] === top && this.corners[1] === bottom))
            return;
        this.corners = [top, bottom];
        this.area.queue_repaint();
    }

    /// Fades the gradient in, darker at the top or at the bottom if `reverse`, or out if `show`
    /// is false.
    set_shown(show, reverse = this.reverse) {
        if (this.destroyed)
            return;
        // keep the direction of a gradient fading out
        if (show && reverse !== this.reverse) {
            this.reverse = reverse;
            this.area.queue_repaint();
        }
        if (show === this.shown)
            return;
        this.shown = show;

        if (show)
            this.area.show();
        this.area.ease({
            opacity: show ? 255 : 0,
            duration: FADE_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (!this.shown)
                    this.area.hide();
            },
        });
    }

    _repaint(area) {
        const cr = area.get_context();
        const [width, height] = area.get_surface_size();
        const [top, bottom] = this.corners;

        if (top || bottom) {
            cr.newSubPath();
            cr.arc(width - top, top, top, -Math.PI / 2, 0);
            cr.arc(width - bottom, height - bottom, bottom, 0, Math.PI / 2);
            cr.arc(bottom, height - bottom, bottom, Math.PI / 2, Math.PI);
            cr.arc(top, top, top, Math.PI, 3 * Math.PI / 2);
            cr.closePath();
            cr.clip();
        }

        const pattern = this.reverse
            ? new Cairo.LinearGradient(0, height, 0, 0)
            : new Cairo.LinearGradient(0, 0, 0, height);
        for (let i = 0; i <= STOPS; i++) {
            const t = i / STOPS;
            pattern.addColorStopRGBA(t, 0, 0, 0, gradient_alpha(t));
        }
        cr.setSource(pattern);
        cr.paint();
        cr.$dispose();
    }

    destroy() {
        if (this.destroyed)
            return;
        this.area.remove_all_transitions();
        this.group.destroy();
    }
}
