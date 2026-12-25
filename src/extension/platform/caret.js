// SPDX-License-Identifier: GPL-3.0-or-later

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

function contains(outer, x, y) {
    return x >= outer.x && x <= outer.x + outer.width &&
        y >= outer.y && y <= outer.y + outer.height;
}

// Knows where the caret of the focused app is. It follows typing and clicks.
// After InputMethod.commit() GTK reports the position from before the commit,
// until the next key press.
export class Caret {
    constructor() {
        this._window = null;
        this._rect = null;
        Main.inputMethod.connectObject('cursor-location-changed',
            (_inputMethod, rect) => this._onChanged(rect), this);
    }

    destroy() {
        Main.inputMethod.disconnectObject(this);
        this._window = null;
    }

    // The caret, or the pointer when the app does not report a caret.
    getAnchor() {
        const [x, y] = global.get_pointer();
        return this._getCaret() ?? {x, y, width: 0, height: 0};
    }

    _onChanged(rect) {
        // The text fields of the Shell report their caret here too.
        if (global.stage.get_key_focus())
            return;
        this._window = global.display.focus_window;
        // Kept relative to the window, because an app does not report it again
        // when its window is moved, tiled or maximized.
        const frame = this._window?.get_frame_rect();
        this._rect = frame && {
            x: rect.get_x() - frame.x,
            y: rect.get_y() - frame.y,
            width: rect.get_width(),
            height: rect.get_height(),
        };
    }

    _getCaret() {
        const window = global.display.focus_window;
        // The position outlives the text field it belongs to.
        if (!window || window !== this._window || !(this._rect.height > 0) ||
            !Main.inputMethod.currentFocus || global.stage.get_key_focus())
            return null;

        const frame = window.get_frame_rect();
        const x = Math.round(frame.x + this._rect.x);
        const y = Math.round(frame.y + this._rect.y);
        const {width, height} = this._rect;
        const middle = y + height / 2;
        if (!contains(frame, x, middle) ||
            !Main.layoutManager.monitors.some(monitor => contains(monitor, x, middle)))
            return null;
        return {x, y, width: Math.round(width), height: Math.round(height)};
    }
}
