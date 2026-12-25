// SPDX-License-Identifier: GPL-3.0-or-later

import GLib from 'gi://GLib';

// The Shell loads fonts, icons, styles and shaders on first draw, which makes the first
// opening slow. Each step runs in idle time, followed by a frame. `onDone` runs after the last.
export class WarmUp {
    constructor(steps, onDone) {
        this._steps = [...steps];
        this._onDone = onDone;
        this._idleId = 0;
        this._frameId = 0;
        this._queueStep();
    }

    stop() {
        if (this._idleId)
            GLib.Source.remove(this._idleId);
        this._idleId = 0;
        if (this._frameId)
            global.stage.disconnect(this._frameId);
        this._frameId = 0;
    }

    _queueStep() {
        this._idleId = GLib.idle_add(GLib.PRIORITY_LOW, () => {
            this._idleId = 0;
            const step = this._steps.shift();
            if (step)
                this._run(step);
            else
                this._onDone();
            return GLib.SOURCE_REMOVE;
        });
    }

    _run(step) {
        this._frameId = global.stage.connect('after-update', () => {
            this.stop();
            this._queueStep();
        });
        step();
    }
}
