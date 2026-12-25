// SPDX-License-Identifier: GPL-3.0-or-later

import St from 'gi://St';

// As in shelf/trayShape.js: the curves beside the tray, and a circle that comes closest to
// its corners.
const FLARE = 40;
const RADIUS = 42;

// Text stays readable over any window.
const TINTS = {dark: 'rgba(30, 30, 34, 0.72)', light: 'rgba(250, 250, 251, 0.82)'};

export function getGlassLook(dark) {
    return {color: dark ? TINTS.dark : TINTS.light, dark};
}

export function isGlassBlurred(glass) {
    return glass.has_style_class_name('bms-popup-blurred');
}

// A layer below the contents of a window, which Blur my Shell blurs like a menu. `onBlurred`
// tells whether it does.
export function addGlass(windowActor, onBlurred) {
    const glass = new St.Widget({
        style_class: 'bms-popup-blur-target',
        style: `border-radius: 0 0 ${RADIUS}px ${RADIUS}px;`,
    });
    const window = windowActor.meta_window;
    const place = () => {
        // The window has an invisible border around its frame.
        const frame = window.get_frame_rect();
        const buffer = window.get_buffer_rect();
        const flare = FLARE * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        glass.set_position(frame.x - buffer.x + flare, frame.y - buffer.y);
        glass.set_size(Math.max(0, frame.width - 2 * flare), frame.height);
    };
    window.connectObject('size-changed', place, glass);
    glass.connect('notify::style-class',
        () => onBlurred(isGlassBlurred(glass)));
    place();
    windowActor.insert_child_at_index(glass, 0);
    return glass;
}
