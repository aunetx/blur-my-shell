const INTERVAL_US = 1e6 / 30;

// Keep the phase across small scheduling delays so a 60 Hz frame arriving
// just before the deadline doesn't turn a 30 Hz target into 20 Hz.
export class BlurCadence {
    reset() {
        this.capture = null;
        this.deadline = 0;
        this.partialPasses = 0;
    }

    canDefer(backdrop, now) {
        return this.limited && now < this.deadline && this.capture === backdrop.reusableCapture
            && this.geometry === backdrop.actorGeometry && this.revision === backdrop.revision;
    }

    decide(backdrop, valid, limited, now, capture = backdrop.reusableCapture) {
        const same = valid && this.capture === capture
            && this.geometry === backdrop.actorGeometry && this.limited === limited;
        if (same && this.revision === backdrop.revision)
            return backdrop.deferred ? 'throttled' : 'unchanged';
        if (same && limited && now < this.deadline)
            return 'throttled';

        this.capture = capture;
        this.geometry = backdrop.actorGeometry;
        this.limited = limited;
        this.revision = backdrop.revision;
        const onSchedule = same && now - this.deadline < INTERVAL_US;
        this.deadline = (onSchedule ? Math.max(this.deadline, now - INTERVAL_US / 2) : now) + INTERVAL_US;
        return 'refresh';
    }
}
