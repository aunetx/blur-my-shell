import GLib from 'gi://GLib';
import { get_painted_view } from '../../render/backdrop/painted_view.js';

export let mode = 'original';
export let limited = false;
export let limitCapture = false;
export let cacheOutput = false;
export let partialEnabled = false;
export let stats = null;
let timer = 0;
let beforePaint = 0;
let afterPaint = 0;

class Sample {
    start = GLib.get_monotonic_time();
    paints = [];
    captures = 0;
    deferredCaptures = 0;
    cachedOutputs = 0;
    cacheWrites = 0;
    cacheResizes = 0;
    blits = 0;
    copiedPx = 0;
    allocations = 0;
    allocatedPx = 0;
    reused = 0;
    throttled = 0;
    unchanged = 0;
    updates = 0;
    partialUpdates = 0;
    globalBypasses = 0;
    byView = {};
    fullIntermediatePx = 0;
    cachePx = 0;
    fullCachePx = 0;
    down = 0;
    up = 0;
    skippedUp = 0;
    outputs = 0;
    sourceLayers = 0;
    intermediatePx = 0;
    outputPx = 0;
    largest = [0, 0];

    capture(rectangles) {
        this.captures++;
        for (const rect of rectangles) {
            if (rect.width > 0 && rect.height > 0) {
                this.blits++;
                this.copiedPx += rect.width * rect.height;
            }
        }
    }

    allocate(width, height) {
        this.allocations++;
        this.allocatedPx += width * height;
    }

    paint(effect, refresh, passes, blend, input, reason, damage) {
        const view = get_painted_view();
        if (view) {
            const { x, y } = view.layout;
            const counts = this.byView[`${x},${y}`] ??= { paints: 0, updates: 0, cached: 0 };
            counts.paints++;
            if (refresh)
                counts.updates++;
            else if (effect.backdrop?.sharedViews && cacheOutput)
                counts.cached++;
        }
        const { width, height, outputLevel, downTargets, upTargets } = effect;
        this.outputs++;
        this.outputPx += width * height;
        if (width * height > this.largest[0] * this.largest[1])
            this.largest = [width, height];
        if (!refresh) {
            this.reused++;
            if (reason === 'throttled')
                this.throttled++;
            if (reason === 'unchanged')
                this.unchanged++;
            return;
        }
        if (!input)
            this.sourceLayers++;
        if (passes === 1 && blend === 0)
            return;
        this.updates++;
        if (damage)
            this.partialUpdates++;
        this.down += passes;
        this.up += passes - outputLevel;
        this.skippedUp += outputLevel - 1;
        for (let level = 1; level <= passes; level++) {
            const target = downTargets[level];
            this.recordArea(target, damage?.down[level]);
            if (level >= outputLevel && level < passes)
                this.recordArea(upTargets[level], damage?.up[level]);
        }
    }

    recordArea(target, rect) {
        const area = target.usedWidth * target.usedHeight;
        this.fullIntermediatePx += area;
        this.intermediatePx += rect ? rect.width * rect.height : area;
    }

    report() {
        const { start, paints, ...counters } = this;
        paints.sort((a, b) => a - b);
        const p95 = paints[Math.ceil(paints.length * 0.95) - 1];
        console.log('BMS-Kawase ' + JSON.stringify({
            mode, limit: limited ? 30 : null, limitCapture, cacheOutput, partialEnabled,
            seconds: (GLib.get_monotonic_time() - start) / 1e6,
            viewPaints: paints.length, paintP95ms: p95 === undefined ? null : p95 / 1000,
            ...counters,
        }));
    }
}

export function startBenchmark(settings, connections) {
    const update = () => {
        stopBenchmark();
        mode = settings.get_string('dynamic-kawase-mode');
        limited = settings.get_boolean('dynamic-kawase-limit');
        limitCapture = settings.get_boolean('dynamic-kawase-capture') && limited;
        cacheOutput = settings.get_boolean('dynamic-kawase-cache') && limited;
        partialEnabled = settings.get_boolean('dynamic-kawase-damage') && cacheOutput && limitCapture;
        global.stage.queue_redraw();
        if (!settings.get_boolean('dynamic-kawase-stats'))
            return;
        stats = new Sample();
        let start;
        beforePaint = global.stage.connect('before-paint', () => start = GLib.get_monotonic_time());
        afterPaint = global.stage.connect('after-paint', () => {
            if (start)
                stats.paints.push(GLib.get_monotonic_time() - start);
            start = 0;
        });
        timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5000, () => {
            stats.report();
            stats = new Sample();
            return GLib.SOURCE_CONTINUE;
        });
    };
    connections.connect(settings, ['changed::dynamic-kawase-mode', 'changed::dynamic-kawase-stats',
        'changed::dynamic-kawase-limit', 'changed::dynamic-kawase-capture',
        'changed::dynamic-kawase-cache', 'changed::dynamic-kawase-damage'], update);
    update();
}

export function stopBenchmark() {
    if (timer) {
        GLib.Source.remove(timer);
        global.stage.disconnect(beforePaint);
        global.stage.disconnect(afterPaint);
        timer = 0;
    }
    stats = null;
    mode = 'original';
    limited = false;
    limitCapture = false;
    cacheOutput = false;
    partialEnabled = false;
}
