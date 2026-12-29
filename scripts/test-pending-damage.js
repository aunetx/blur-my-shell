// Run with gjs -m and Mutter's library and typelib paths.
import Mtk from 'gi://Mtk';
import { kawaseDamage, redrawClip } from '../src/effects/blur/kawase_damage.js';
import { getKawaseConfiguration } from '../src/effects/blur/kawase_sampling.js';
import { cancelSettlement, queueDamageRedraw } from '../src/render/backdrop/capture_damage.js';

function check(condition, description) {
    if (!condition)
        throw new Error(description);
}

const stage = {
    updates: 0,
    connect(signal, callback) {
        check(signal === 'after-update' && !this.callback, 'Unexpected subscription');
        this.callback = callback;
        return 1;
    },
    disconnect(id) {
        check(id === 1 && this.callback, 'Unexpected disconnect');
        this.callback = null;
    },
    schedule_update() { this.updates++; },
};
const view = {};
const clips = [];
const actor = {
    width: 1024, height: 80, mapped: true,
    get_stage: () => stage,
    queue_redraw_with_clip: clip => clips.push(clip),
};
const target = {};
const { passes } = getKawaseConfiguration(30);
function paint(rect) {
    const pending = target.pendingDamage;
    target.pendingDamage = null;
    const damage = kawaseDamage(rect, actor.width, actor.height, passes);
    damage.scale = 1;
    damage.clip = new Mtk.Rectangle(redrawClip(damage.output, 1, actor.width, actor.height));
    target.damage = damage;
    queueDamageRedraw(actor, view, target, pending);
    stage.callback?.(stage, view);
}

// A 14px strip at x=319 fits entirely inside the first redraw. Clutter
// reports just that redraw, even though the new blur extends past x=332.
paint({ x: 250, y: 0, width: 14, height: actor.height });
check(clips[0].x === 179 && clips[0].width === 154, 'Wrong first halo');
paint(clips[0]);
check(stage.updates === 1 && clips.length === 1, 'Expected a quiet update');
stage.callback(stage, {});
check(clips.length === 1, 'Another monitor flushed the repair');
stage.callback(stage, view);
check(clips.length === 2 && clips[1].x <= 179 && clips[1].x + clips[1].width >= 397
    && clips[1].width < actor.width, 'Missing or full-width repair');
paint(clips[1]);
check(!stage.callback && !target.pendingDamage && clips.length === 2, 'Recursive repair');

// Motion continues across several pairs of frames. Keep the original
// clip size during motion and cover both ends when it stops.
for (const x of [250, 319, 383]) {
    paint({ x, y: 0, width: 14, height: actor.height });
    check(clips.at(-1).width <= 154, 'Growing redraw during motion');
    paint(clips.at(-1));
}
check(clips.length === 5, 'Unexpected repairs during motion');
stage.callback(stage, view);
const repair = clips.at(-1);
check(repair.x <= 115 && repair.x + repair.width >= 525, 'Lost previous damage');
paint(repair);
check(!stage.callback && !target.pendingDamage, 'Repair did not stop');

paint({ x: 250, y: 0, width: 14, height: actor.height });
paint(clips.at(-1));
cancelSettlement(target);
check(!stage.callback && !target.settlement, 'Stage handler kept after release');
