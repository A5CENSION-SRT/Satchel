// SPDX-License-Identifier: GPL-3.0-or-later

import GLib from 'gi://GLib';

// The Shell loads fonts, icons, styles and shaders when they are first drawn,
// which makes the first opening slow. This draws things ahead of that: it runs
// each step in idle time, with a frame drawn after each. `onDone` follows the
// last one, and nothing runs again.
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
