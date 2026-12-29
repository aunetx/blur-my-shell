import assert from 'node:assert/strict';
import { BlurCadence } from '../src/effects/blur/cadence.js';
import { FusedEffects } from '../src/effects/blur/fused_effects.js';
import {
    compactViews,
    getKawaseConfiguration,
    matchesViewLayout,
    outputCacheFits,
    reconstruction,
    viewFilterBounds,
} from '../src/effects/blur/kawase_sampling.js';
import { localDamageBounds, kawaseDamage } from '../src/effects/blur/kawase_damage.js';

// Checking a cache hit must not consume a pending change to the shader.
const pipeline = {
    get_uniform_location: name => name,
    set_uniform_1f() {},
};
const effect = {
    constructor: { fused_pass: { uniforms: ['strength'] } },
    enabled: true,
    _bms_uniforms: new Map([['strength', 0.4]]),
};
const fused = new FusedEffects([effect]);
assert.equal(fused.isCurrent(pipeline), false);
assert.equal(fused.upload(pipeline), true);
assert.equal(fused.isCurrent(pipeline), true);
assert.equal(fused.isCurrent({ ...pipeline }), false);
effect._bms_uniforms.set('strength', 0.8);
assert.equal(fused.isCurrent(pipeline), false);
assert.equal(fused.upload(pipeline), true);
effect.enabled = false;
assert.equal(fused.isCurrent(pipeline), false);
assert.equal(fused.upload(pipeline), true);
assert.equal(fused.isCurrent(pipeline), true);

const cache = { width: 1280, height: 768, usedWidth: 880, usedHeight: 540, resizedAt: 100 };
assert.equal(outputCacheFits(cache, 880, 540, 2000099), true);
assert.equal(outputCacheFits(cache, 880, 540, 2000100), false);
assert.equal(outputCacheFits(cache, 881, 540, 3000000), true);
assert.equal(outputCacheFits(cache, 1280, 768, 3000000), true);
assert.equal(outputCacheFits(cache, 1281, 540, 101), false);
assert.equal(outputCacheFits(cache, 880, 769, 101), false);

const windowBounds = { x: 0, y: 0, width: 880, height: 540 };
function splitViews({ width, height }, seam) {
    return [0, seam].map(x => ({
        identity: x,
        geometry: {
            width, height, destinationX: x, destinationY: 0,
            copyWidth: x ? width - x : seam, copyHeight: height,
        },
    }));
}

const pair = splitViews(windowBounds, 440);
const layout = {
    ...windowBounds, scale: 2, passes: 5,
    views: pair.map(v => ({ identity: v.identity, ...v.geometry })),
};
assert.ok(matchesViewLayout(layout, splitViews(windowBounds, 440), windowBounds, 2, 5));
assert.ok(!matchesViewLayout(layout, pair, windowBounds, 1, 5));
assert.ok(!matchesViewLayout(layout, pair, windowBounds, 2, 4));
assert.ok(!matchesViewLayout(layout, pair.slice(1), windowBounds, 2, 5));
assert.ok(!matchesViewLayout(layout, pair, { ...windowBounds, height: 541 }, 2, 5));
for (const key of ['width', 'height', 'copyWidth', 'copyHeight', 'destinationX', 'destinationY']) {
    const changed = splitViews(windowBounds, 440);
    changed[1].geometry[key]++;
    assert.ok(!matchesViewLayout(layout, changed, windowBounds, 2, 5));
}
pair[0].identity = {};
assert.ok(!matchesViewLayout(layout, pair, windowBounds, 2, 5));

const odd = { ...windowBounds, width: 881 };
assert.equal(compactViews(splitViews(odd, 440), odd, 2, 5), null);
assert.equal(compactViews(splitViews(windowBounds, 20), windowBounds, 1, 4), null);
const vertical = { ...windowBounds, height: 544 };
const stacked = [0, 272].map(y => ({
    identity: y,
    geometry: {
        width: 880, height: 544, destinationX: 0, destinationY: y,
        copyWidth: 880, copyHeight: 272,
    },
}));
const stack = compactViews(stacked, vertical, 1, 4);
assert.deepEqual(stack.local, { x: 0, y: 0, width: 880, height: 336 });
assert.deepEqual(stack.filters.get(272), { ...stack.local, y: 208 });
for (const scale of [1, 2]) {
    const passes = scale === 1 ? 4 : 5;
    const crop = slice => viewFilterBounds(slice, windowBounds, 880 * scale, 540 * scale, passes);
    assert.equal(crop(windowBounds), null);
    assert.deepEqual(crop({ ...windowBounds, width: 440 }), { ...windowBounds, width: 512 });
    assert.deepEqual(crop({ ...windowBounds, x: 440, width: 440 }),
        { ...windowBounds, x: 368, width: 512 });
    assert.deepEqual(crop({ ...windowBounds, y: 270, height: 270 }),
        { ...windowBounds, y: 192, height: 348 });
    for (const seam of [353, 440, 527]) {
        const views = splitViews(windowBounds, seam);
        const { local, filters } = compactViews(views, windowBounds, scale, passes);
        assert.equal(local.width, seam === 440 ? 512 : 592);
        for (const { identity: x, geometry } of views) {
            const filter = filters.get(x);
            const required = crop({ ...windowBounds, x, width: geometry.copyWidth });
            assert.equal(filter.width, local.width);
            assert.equal(filter.height, windowBounds.height);
            assert.ok(filter.x <= required.x);
            assert.ok(filter.x + filter.width >= required.x + required.width);
            for (let i = 0; i <= passes; i++) {
                assert.equal(filter.x * scale % 2 ** i, 0);
                assert.equal(filter.width * scale % 2 ** i, 0);
            }
        }
    }
}

// Walk backwards through the bilinear taps at either edge of a visible
// slice. Every sampled texel centre must survive the clip at its level.
function checkViewEdge(width, start, end, passes, outputLevel) {
    const bounds = { x: 0, y: 0, width, height: 525 };
    const clip = viewFilterBounds({ ...bounds, x: start, width: end - start },
        bounds, width, bounds.height, passes) ?? bounds;
    let lo = start / width;
    let hi = end / width;
    function sample(level, offset) {
        const size = Math.ceil(width / 2 ** level);
        const first = Math.max(0, Math.floor(lo * size - 0.5 - offset));
        const last = Math.min(size - 1, Math.ceil(hi * size - 0.5 + offset));
        lo = (first + 0.5) / size;
        hi = (last + 0.5) / size;
        assert.ok(lo * width >= clip.x && hi * width < clip.x + clip.width);
    }
    sample(outputLevel, 0);
    for (let i = outputLevel + 1; i <= passes; i++)
        sample(i, 0.5);
    for (let i = passes - 1; i >= 0; i--)
        sample(i, 1);
}
for (const width of [879, 1100, 1321, 1760, 3840]) {
    for (const passes of [1, 2, 3, 4, 5, 6, 7]) {
        for (const mode of ['original', 'asymmetric', 'single-pass']) {
            const { outputLevel } = reconstruction(mode, passes);
            checkViewEdge(width, 0, width / 2, passes, outputLevel);
            checkViewEdge(width, width / 3, width, passes, outputLevel);
            checkViewEdge(width, width / 4, width * 0.7, passes, outputLevel);
        }
    }
}

const geometry = { sourceX: 90, sourceY: 30, width: 300, height: 200 };
assert.equal(localDamageBounds([], geometry), null);
const band = { x: 90, y: 30, width: 179, height: 200 };
assert.deepEqual(localDamageBounds([band], geometry), { ...band, x: 0, y: 0 });
for (const width of [180, 300])
    assert.equal(localDamageBounds([{ ...band, width }], geometry), null);
assert.equal(localDamageBounds([
    { x: 90, y: 30, width: 1, height: 1 },
    { x: 389, y: 229, width: 1, height: 1 },
    { get width() { assert.fail('Global damage should stop the scan'); } },
], geometry), null);
assert.deepEqual(localDamageBounds([
    { x: 100, y: 40, width: 5, height: 5 },
    { x: 180, y: 70, width: 11, height: 9 },
], geometry), { x: 10, y: 10, width: 91, height: 39 });

// Independently enumerate texels reached by bilinear taps. A missed
// destination texel would leave part of the previous frame in the cache.
function checkAxis(size, changed, passes) {
    const { outputLevel } = reconstruction('asymmetric', passes);
    const dirty = kawaseDamage({ x: changed, y: changed, width: 1, height: 1 },
        size, size, passes, outputLevel);
    let affected = new Set([changed]);
    let source = size;
    function check(rect, dest, offsets) {
        assert.ok(rect.x === rect.y && rect.width === rect.height);
        assert.ok(rect.x >= 0 && rect.width > 0 && rect.x + rect.width <= dest);
        const next = new Set();
        for (let i = 0; i < dest; i++) {
            const uv = (i + 0.5) * source / dest - 0.5;
            for (const offset of offsets) {
                const texel = Math.max(0, Math.min(source - 1, uv + offset));
                if (affected.has(Math.floor(texel)) || affected.has(Math.ceil(texel))) {
                    assert.ok(i >= rect.x && i < rect.x + rect.width);
                    next.add(i);
                }
            }
        }
        affected = next;
        source = dest;
    }
    for (let level = 1; level <= passes; level++)
        check(dirty.down[level], Math.ceil(size / 2 ** level), [-1, 0, 1]);
    for (let level = passes - 1; level >= outputLevel; level--)
        check(dirty.up[level], Math.ceil(size / 2 ** level), [-0.5, 0.5]);
    check(dirty.output, size, [0]);
    assert.ok(dirty.output.x <= changed && changed < dirty.output.x + dirty.output.width);
}

for (const size of [1, 2, 17, 127, 540, 879, 1920]) {
    for (const changed of [0, Math.floor(size / 3), size - 1]) {
        for (let passes = 1; passes <= 7; passes++)
            checkAxis(size, changed, passes);
    }
}

for (const rate of [24, 60, 75, 120, 144]) {
    const cadence = new BlurCadence();
    const backdrop = { reusableCapture: {}, actorGeometry: [], revision: 0 };
    let updates = 0;
    for (let frame = 0; frame < rate * 10; frame++) {
        backdrop.revision++;
        const now = Math.round(frame * 1e6 / rate);
        if (cadence.decide(backdrop, frame > 0, true, now) === 'refresh')
            updates++;
    }
    assert.ok(Math.abs(updates - Math.min(rate, 30) * 10) <= 1, rate + ' Hz: ' + updates);

    cadence.reset();
    let copies = 0;
    for (let frame = 0; frame < rate * 10; frame++) {
        const now = Math.round(frame * 1e6 / rate);
        backdrop.deferred = cadence.canDefer(backdrop, now);
        if (!backdrop.deferred) {
            copies++;
            backdrop.revision++;
        }
        const result = cadence.decide(backdrop, frame > 0, true, now);
        assert.equal(result, backdrop.deferred ? 'throttled' : 'refresh');
    }
    assert.equal(copies, updates);
}

// Two views share a changing backdrop, but painting one must not consume
// the other's deadline. Simulate 60 Hz and 120 Hz with a half-frame offset.
const joined = { actorGeometry: [], revision: 0, reusableCapture: null };
const displays = [60, 120].map(rate => ({
    rate, clock: new BlurCadence(), identity: {}, updates: 0,
}));
for (let tick = 0; tick < 2400; tick++) {
    for (const [i, display] of displays.entries()) {
        if (tick % (240 / display.rate) !== i)
            continue;
        joined.revision++;
        const now = Math.round(tick * 1e6 / 240);
        if (display.clock.decide(joined, true, true, now, display.identity) === 'refresh')
            display.updates++;
    }
}
for (const { clock, identity, updates } of displays) {
    assert.ok(Math.abs(updates - 300) <= 1);
    assert.equal(clock.decide(joined, true, true, clock.deadline - 1, {}), 'refresh');
    clock.reset();
    assert.equal(clock.decide(joined, true, true, 0, identity), 'refresh');
}

const cadence = new BlurCadence();
const source = { reusableCapture: {}, actorGeometry: [], revision: 0 };
assert.equal(cadence.decide(source, false, true, 0), 'refresh');
assert.equal(cadence.canDefer(source, 1000), true);
assert.equal(cadence.canDefer({ ...source, actorGeometry: [] }, 1000), false);
assert.equal(cadence.canDefer({ ...source, reusableCapture: {} }, 1000), false);
assert.equal(cadence.canDefer(source, 34000), false);
assert.equal(cadence.decide(source, true, true, 1000), 'unchanged');
source.revision++;
assert.equal(cadence.decide(source, true, true, 16000), 'throttled');
assert.equal(cadence.decide(source, true, true, 44000), 'refresh');
source.actorGeometry = [];
assert.equal(cadence.decide(source, true, true, 45000), 'refresh');
source.reusableCapture = {};
assert.equal(cadence.decide(source, true, true, 46000), 'refresh');
assert.equal(cadence.decide(source, true, false, 47000), 'refresh');
assert.equal(cadence.canDefer(source, 47500), false);
source.revision++;
assert.equal(cadence.decide(source, true, false, 48000), 'refresh');
cadence.reset();
assert.equal(cadence.decide(source, true, true, 49000), 'refresh');

for (const [mode, expected] of [
    ['original', [0, 1, 2, 3, 4]],
    ['asymmetric', [0, 0, 1, 2, 3]],
    ['single-pass', [0, 0, 0, 0, 0]],
]) {
    for (const [index, radius] of [0, 10, 20, 30, 60].entries()) {
        const { passes } = getKawaseConfiguration(radius);
        const { outputLevel, directBlend } = reconstruction(mode, passes);
        assert.equal(passes - outputLevel, expected[index]);
        assert.equal(directBlend, passes > 1 && passes === outputLevel);
    }
    // The final blend of a level and the initial blend of its successor
    // must select the same pyramid level at every radius boundary.
    let previous = 1;
    for (let i = 0; i <= 8000; i++) {
        const { passes, blend } = getKawaseConfiguration(i / 10);
        const { outputLevel, directBlend } = reconstruction(mode, passes);
        assert.ok(blend >= 0 && blend <= 1);
        assert.ok(outputLevel >= 1 && outputLevel <= passes);
        if (passes !== previous) {
            const old = reconstruction(mode, previous);
            assert.equal(directBlend ? passes - 1 : outputLevel, old.outputLevel);
            previous = passes;
        }
    }
}
