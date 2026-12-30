// Run with gjs -m and Mutter's library and typelib paths.
import Mtk from 'gi://Mtk';
import { kawaseDamage, localDamageBounds, redrawClip } from '../src/effects/blur/kawase_damage.js';
import { getKawaseConfiguration } from '../src/effects/blur/kawase_sampling.js';
import { coversCapture, queueDamageRedraw } from '../src/render/backdrop/capture_damage.js';

function check(condition, description) {
    if (!condition)
        throw new Error(description);
}

const geometry = {
    sourceX: 0, sourceY: 0, width: 1024, height: 80, copyWidth: 1024, copyHeight: 80,
};
const { width, height } = geometry;
const full = { x: 0, y: 0, width, height };
const { passes } = getKawaseConfiguration(30);
const clips = [];
const actor = { queue_redraw_with_clip: clip => clips.push(clip) };
function paint(target, rect) {
    const pending = target.pendingDamage;
    target.pendingDamage = null;
    const local = localDamageBounds([rect], geometry);
    if (!local) {
        check(coversCapture([rect], geometry), 'Expected a complete paint');
        return;
    }
    target.damage = kawaseDamage(local, width, height, passes);
    if (!pending)
        target.damage.clip = new Mtk.Rectangle(redrawClip(target.damage.output, 1, width, height));
    queueDamageRedraw(actor, target, pending, () => clips.push(full));
}

// The second strip (x=319) fits exactly in the first halo. A third one
// (x=383) can arrive during the repair. There must be no exposed edge.
const first = {};
const second = {};
for (let i = 0; i < 3; i++) {
    paint(first, { x: 250, y: 0, width: 14, height });
    const halo = clips.pop();
    check(halo.x === 179 && halo.width === 154, 'Wrong first halo');
    paint(second, { x: 600, y: 0, width: 14, height });
    check(clips.pop().width < width && second.pendingDamage, 'Another view inherited the repair');
    paint(first, halo);
    check(clips.pop() === full && !first.pendingDamage, 'Ambiguous clip did not request full coverage');
    paint(first, full);
    check(!first.pendingDamage && !clips.length, 'Repair fed back into itself');
    paint(second, full);
    check(!second.pendingDamage && !clips.length, 'Full damage kept a pending clip');
}
