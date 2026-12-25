// SPDX-License-Identifier: GPL-3.0-or-later

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

function contains(outer, x, y) {
    return x >= outer.x && x <= outer.x + outer.width &&
        y >= outer.y && y <= outer.y + outer.height;
}

// The caret follows typing and clicks. After InputMethod.commit() GTK reports
// the position from before the commit, until the next key press.
function getCaret() {
    const rect = Main.inputMethod._cursorRect;
    const window = global.display.focus_window;
    // The rect outlives the text field it belongs to, and a focused Shell
    // entry replaces it.
    if (!rect || !(rect.height > 0) || !window || !Main.inputMethod.currentFocus ||
        global.stage.get_key_focus())
        return null;

    const middle = rect.y + rect.height / 2;
    if (!contains(window.get_frame_rect(), rect.x, middle) ||
        !Main.layoutManager.monitors.some(monitor => contains(monitor, rect.x, middle)))
        return null;

    return {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
    };
}

export function getAnchor() {
    const [x, y] = global.get_pointer();
    return getCaret() ?? {x, y, width: 0, height: 0};
}
