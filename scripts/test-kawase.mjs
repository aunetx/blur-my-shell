import assert from 'node:assert/strict';
import { BlurCadence } from '../src/effects/blur/cadence.js';
import { getKawaseConfiguration, outputCacheFits, reconstruction } from '../src/effects/blur/kawase_sampling.js';
import { localDamageBounds, kawaseDamage } from '../src/effects/blur/kawase_damage.js';

const cache = { width: 1280, height: 768, usedWidth: 880, usedHeight: 540, resizedAt: 100 };
assert.equal(outputCacheFits(cache, 880, 540, 2000099), true);
assert.equal(outputCacheFits(cache, 880, 540, 2000100), false);
assert.equal(outputCacheFits(cache, 881, 540, 3000000), true);
assert.equal(outputCacheFits(cache, 1280, 768, 3000000), true);
assert.equal(outputCacheFits(cache, 1281, 540, 101), false);
assert.equal(outputCacheFits(cache, 880, 769, 101), false);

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
