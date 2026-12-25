// SPDX-License-Identifier: GPL-3.0-or-later
//
// Helpers for automation scripts started by run.sh.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const testDir = GLib.getenv('SATCHEL_TEST_DIR');
let failures = 0;

export function sleep(ms) {
    return new Promise(resolve => {
        GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, ms, resolve);
    });
}

export function report(...args) {
    printerr('TEST', ...args.map(a => typeof a === 'string' ? a : JSON.stringify(a)));
}

export function check(condition, name) {
    report(condition ? 'ok' : 'FAIL', name);
    if (!condition)
        failures++;
}

// For a time in ms. A server draws without a graphics card, which takes longer.
export function isQuick(time, limit) {
    return time < limit * (global.backend.is_rendering_hardware_accelerated() ? 1 : 6);
}

export async function waitFor(callback, name, timeout = 5000) {
    for (let waited = 0; waited < timeout; waited += 25) {
        const value = callback();
        if (value)
            return value;
        await sleep(25);
    }
    throw new Error(`Timed out waiting for ${name}`);
}

export function waitForWindow(title) {
    return waitFor(() => global.get_window_actors()
        .map(actor => actor.meta_window)
        .find(window => window.title === title), `window "${title}"`);
}

export function spawnClient(...args) {
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
    launcher.setenv('WAYLAND_DISPLAY', 'satchel-test', true);
    launcher.setenv('GDK_BACKEND', 'wayland', true);
    const client = Meta.WaylandClient.new_subprocess(global.context, launcher,
        ['python3', GLib.build_filenamev([testDir, 'client.py']), ...args]);
    // Otherwise the window stays on the screen after the client exits.
    launcher.close();
    return client;
}

export class Input {
    constructor() {
        const seat = Clutter.get_default_backend().get_default_seat();
        this._keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        this._pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    }

    press(...keyvals) {
        for (const keyval of keyvals)
            this._keyboard.notify_keyval(GLib.get_monotonic_time(), keyval, Clutter.KeyState.PRESSED);
        for (const keyval of keyvals.reverse())
            this._keyboard.notify_keyval(GLib.get_monotonic_time(), keyval, Clutter.KeyState.RELEASED);
    }

    // Keys by their place, as Linux key codes.
    pressCodes(...codes) {
        for (const code of codes)
            this._keyboard.notify_key(GLib.get_monotonic_time(), code, Clutter.KeyState.PRESSED);
        for (const code of codes.reverse())
            this._keyboard.notify_key(GLib.get_monotonic_time(), code, Clutter.KeyState.RELEASED);
    }

    async type(text) {
        for (const char of text) {
            this.press(Clutter.unicode_to_keysym(char.codePointAt(0)));
            await sleep(10);
        }
    }

    move(x, y) {
        this._pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
    }

    button(pressed) {
        this._pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY,
            pressed ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);
    }
}

// The body of a test script's run(). Prints "TEST done N", N being the number
// of failures; the Shell exits when run() returns.
export async function runTest(callback) {
    try {
        // Not turned off in run.sh: without animations the Shell starts so fast
        // that it misses its own signal and then ignores all shortcuts.
        new Gio.Settings({schema_id: 'org.gnome.desktop.interface'})
            .set_boolean('enable-animations', false);
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible, 'overview to close');
        await callback();
    } catch (e) {
        report('FAIL', `${e.message}\n${e.stack}`);
        failures++;
    }
    report(`done ${failures}`);
}
