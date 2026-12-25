// SPDX-License-Identifier: GPL-3.0-or-later

import GLib from 'gi://GLib';

// Named one-shot timers. Starting one again replaces it.
export class Timeouts {
    constructor() {
        this.ids = new Map();
    }

    start(name, delay, callback) {
        this.stop(name);
        this.ids.set(name, GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, delay, () => {
            this.ids.delete(name);
            callback();
        }));
    }

    stop(name) {
        if (this.ids.has(name))
            GLib.source_remove(this.ids.get(name));
        this.ids.delete(name);
    }

    stopAll() {
        [...this.ids.keys()].forEach(name => this.stop(name));
    }
}
