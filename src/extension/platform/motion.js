// SPDX-License-Identifier: GPL-3.0-or-later
//
// Animation curves and times, as in the Shell's own menus and lists.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';

const MODE = Clutter.AnimationMode.EASE_OUT_QUAD;

export const SOFTLY = {duration: 150, mode: MODE};
export const SCROLLING = {duration: 100, mode: MODE};
export const PAGE_TURN = {duration: 200, mode: MODE};

// Whether the user has asked the system for less motion. Then things only fade.
export function prefersLessMotion() {
    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    return settings.settings_schema.has_key('reduced-motion') &&
        settings.get_string('reduced-motion') === 'reduce';
}

// Instant for users who prefer less motion.
export function moving(motion) {
    return prefersLessMotion() ? {...motion, duration: 0} : motion;
}

export function sliding(distance) {
    return prefersLessMotion() ? 0 : distance;
}
