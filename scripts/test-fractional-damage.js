// Run with gjs -m and Mutter's library and typelib paths.
import Mtk from 'gi://Mtk';
import { captureRectangles } from '../src/render/backdrop/capture_damage.js';
import {
    coversFractionalHalo, localDamageBounds, redrawClip,
} from '../src/effects/blur/kawase_damage.js';

function check(condition, description) {
    if (!condition)
        throw new Error(description);
}

// Round-trip a logical redraw through the actual fractional capture erosion.
// Offset the window by a logical pixel to vary the physical origin's phase.
for (const scale of [1.25, 4 / 3, 1.5, 5 / 3]) {
    for (const origin of [80, 81, 82, 83]) {
        const layout = { x: -1920, y: 1080 };
        const view = { layout, get_scale: () => scale };
        const start = Math.floor(origin * scale);
        const width = Math.ceil((origin + 879) * scale) - start;
        const height = Math.ceil((origin + 539) * scale) - start;
        const geometry = {
            sourceX: start, sourceY: start, width, height, copyWidth: width, copyHeight: height,
        };
        for (const [x, y] of [[0, 0], [31, 47], [width - 101, height - 97]]) {
            const out = { x, y, width: 101, height: 97 };
            const clip = redrawClip(out, scale, 879, 539);
            const region = Mtk.Region.create_rectangle(new Mtk.Rectangle({
                x: layout.x + origin + clip.x, y: layout.y + origin + clip.y,
                width: clip.width, height: clip.height,
            }));
            const context = { get_redraw_clip: () => region };
            const { rectangles } = captureRectangles(context, view, geometry);
            const rect = localDamageBounds(rectangles, geometry);
            check(rect && coversFractionalHalo(rect, out, clip, scale),
                JSON.stringify({ scale, origin, out, rect, clip }));
            check(!coversFractionalHalo({ ...out, width: 100 }, out, clip, scale),
                'Incomplete halo accepted');
            check(!coversFractionalHalo({ ...out, width: 120 }, out, clip, scale),
                'Unexpected damage outside the requested clip accepted');
        }
    }
}
