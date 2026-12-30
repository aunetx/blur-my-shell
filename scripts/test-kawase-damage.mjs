import assert from 'node:assert/strict';
import { localDamageBounds, kawaseDamage } from '../src/effects/blur/kawase_damage.js';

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
    const dirty = kawaseDamage({ x: changed, y: changed, width: 1, height: 1 },
        size, size, passes);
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
    for (let level = passes - 1; level >= 1; level--)
        check(dirty.up[level], Math.ceil(size / 2 ** level), [-0.5, 0.5]);
    check(dirty.output, size, [0]);
    assert.ok(dirty.output.x <= changed && changed < dirty.output.x + dirty.output.width);
}

for (let size = 1; size <= 32; size++) {
    for (let changed = 0; changed < size; changed++) {
        for (let passes = 1; passes <= 5; passes++)
            checkAxis(size, changed, passes);
    }
}

for (const size of [127, 540, 879, 1920]) {
    for (const changed of [0, Math.floor(size / 3), size - 1]) {
        for (let passes = 1; passes <= 7; passes++)
            checkAxis(size, changed, passes);
    }
}
