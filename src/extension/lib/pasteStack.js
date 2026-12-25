// SPDX-License-Identifier: GPL-3.0-or-later

// Clip ids waiting to be pasted, first in, first out.
export class PasteStack {
    constructor() {
        this.ids = [];
        this._collecting = false;
        this._callbacks = new Map();
        this._nextHandler = 1;
    }

    get collecting() {
        return this._collecting;
    }

    set collecting(collecting) {
        if (collecting === this._collecting)
            return;
        this._collecting = collecting;
        this._changed();
    }

    push(id) {
        this.ids.push(id);
        this._changed();
    }

    next() {
        if (this.ids.length === 0)
            return null;
        const id = this.ids.shift();
        this._changed();
        return id;
    }

    clear() {
        this.ids = [];
        this._changed();
    }

    connect(callback) {
        const id = this._nextHandler++;
        this._callbacks.set(id, callback);
        return id;
    }

    disconnect(id) {
        this._callbacks.delete(id);
    }

    _changed() {
        for (const callback of this._callbacks.values())
            callback();
    }
}
