// SPDX-License-Identifier: GPL-3.0-or-later
//
// How things move: with the curve and the times of the Shell's own menus and
// lists. ease() turns animations off with the setting for that, and continues
// from where an unfinished one is.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';

const MODE = Clutter.AnimationMode.EASE_OUT_QUAD;

// For what appears, disappears or changes its place or size.
export const SOFTLY = {duration: 150, mode: MODE};
// Keeps up with a key that is held down.
export const SCROLLING = {duration: 100, mode: MODE};
// For a change of everything at once, which the eye needs longer to follow.
export const PAGE_TURN = {duration: 200, mode: MODE};

// Whether the user has asked the system for less motion. Then things only fade.
export function prefersLessMotion() {
    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    return settings.settings_schema.has_key('reduced-motion') &&
        settings.get_string('reduced-motion') === 'reduce';
}

// The time for a movement, given the one it has without that wish.
export function moving(motion) {
    return prefersLessMotion() ? {...motion, duration: 0} : motion;
}

// How far something slides while it fades in.
export function sliding(distance) {
    return prefersLessMotion() ? 0 : distance;
}
