// SPDX-License-Identifier: GPL-3.0-or-later

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import IBus from 'gi://IBus';
import Pango from 'gi://Pango';

import {getXkbInfo} from 'resource:///org/gnome/shell/misc/keyboardManager.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {getInputSourceManager} from 'resource:///org/gnome/shell/ui/status/keyboard.js';

// Window classes (X11) and app IDs (Wayland) of terminals, in lower case.
// There Ctrl+V is a control character and Ctrl+Shift+V pastes.
const TERMINALS = new Set([
    'alacritty',
    'com.gexperts.tilix',
    'com.mitchellh.ghostty',
    'com.raggesilver.blackbox',
    'foot',
    'gnome-terminal-server',
    'kitty',
    'konsole',
    'org.gnome.console',
    'org.gnome.ptyxis',
    'org.gnome.terminal',
    'org.kde.konsole',
    'org.wezfurlong.wezterm',
    'terminator',
    'tilix',
    'xfce4-terminal',
]);

const HELD_MODIFIERS = Clutter.ModifierType.SHIFT_MASK | Clutter.ModifierType.CONTROL_MASK |
    Clutter.ModifierType.MOD1_MASK | Clutter.ModifierType.MOD4_MASK |
    Clutter.ModifierType.SUPER_MASK | Clutter.ModifierType.META_MASK;

// Wayland limits a message to 4096 bytes, so longer text cannot be committed.
const MAX_COMMIT_BYTES = 2000;

// Linux key code of the key that is V on a QWERTY keyboard.
const KEY_V = 47;

const POLL_MS = 5;
const GRAB_TIMEOUT_MS = 1000;
// Apps take 5 ms to report a focused text field. Some never do.
const TEXT_FOCUS_TIMEOUT_MS = 50;
const MODIFIER_TIMEOUT_MS = 3000;
// Time for the app to read the clipboard before the next paste replaces it.
const SETTLE_MS = 100;

function isTerminal(window) {
    return Main.inputMethod._purpose === IBus.InputPurpose.TERMINAL ||
        TERMINALS.has(window.get_wm_class()?.toLowerCase());
}

function isPasswordField() {
    const {_purpose: purpose, _hints: hints} = Main.inputMethod;
    return purpose === IBus.InputPurpose.PASSWORD || purpose === IBus.InputPurpose.PIN ||
        (hints & (IBus.InputHints.HIDDEN_TEXT | IBus.InputHints.PRIVATE)) !== 0;
}

// Whether the active keyboard layout is one for a language in Latin script.
function hasLatinLayout() {
    const source = getInputSourceManager().currentSource;
    if (!source)
        return true;
    const [, , language] = getXkbInfo().get_layout_info(source.xkbId);
    const scripts = Pango.Language.from_string(language ?? '')?.get_scripts() ?? [];
    return scripts.includes(Pango.Script.LATIN);
}

export class Paster {
    constructor({monitor}) {
        this._monitor = monitor;
        this._keyboard = Clutter.get_default_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        this._queue = Promise.resolve();
        this._timeoutId = 0;
        this._destroyed = false;
    }

    // One paste at a time, so that quick pastes from the stack keep their order.
    // Resolves to whether the clip was pasted, and not only put on the clipboard.
    paste(clip) {
        const result = this._queue.then(() => this._paste(clip));
        this._queue = result.catch(() => {});
        return result;
    }

    async _paste({text, formats = [], plain = false, clipboardOnly = false}) {
        if (this._destroyed)
            return false;

        const onlyText = formats.every(({mime}) => mime.startsWith('text/plain'));
        const asText = onlyText || (plain && text);
        const bytes = new TextEncoder().encode(text);
        await this._monitor.setClip(asText
            ? [{mime: 'text/plain;charset=utf-8', bytes: new GLib.Bytes(bytes)}]
            : formats);
        if (clipboardOnly)
            return false;

        // The popup's grab can end a moment after it closes.
        if (!await this._waitUntil(() => !global.stage.get_key_focus(), GRAB_TIMEOUT_MS) ||
            !global.display.focus_window)
            return false;

        // Without a reported text field the app is sent keys. It may have one
        // all the same, or take a paste without one, like a file manager.
        const hasTextFocus = await this._waitUntil(
            () => Main.inputMethod.currentFocus, TEXT_FOCUS_TIMEOUT_MS);
        if (this._destroyed)
            return false;

        const singleLine = !/[\x00-\x1f\x7f\u0085\u2028\u2029]/.test(text);
        if (hasTextFocus && asText && singleLine && bytes.length <= MAX_COMMIT_BYTES &&
            !isPasswordField()) {
            Main.inputMethod.commit(text);
            return true;
        }

        // Super or Shift can still be down from the shortcut that led here, and
        // would turn Ctrl+V into something else. A virtual keyboard cannot
        // release another keyboard's keys.
        if (!await this._waitUntil(
            () => (global.get_pointer()[2] & HELD_MODIFIERS) === 0, MODIFIER_TIMEOUT_MS))
            return false;

        const window = global.display.focus_window;
        if (!window || global.stage.get_key_focus())
            return false;

        this._pressPasteKeys(isTerminal(window));
        await this._sleep(SETTLE_MS);
        return true;
    }

    _pressPasteKeys(withShift) {
        const modifiers = [Clutter.KEY_Control_L];
        if (withShift)
            modifiers.push(Clutter.KEY_Shift_L);
        // A Russian layout, for example, has no key that types "v". There apps
        // go by the key's position, which on a Latin layout can be another one.
        const latin = hasLatinLayout();
        const {PRESSED, RELEASED} = Clutter.KeyState;
        const time = GLib.get_monotonic_time();
        const notifyModifiers = state => modifiers.forEach(
            keyval => this._keyboard.notify_keyval(time, keyval, state));
        const notifyV = state => latin
            ? this._keyboard.notify_keyval(time, Clutter.KEY_v, state)
            : this._keyboard.notify_key(time, KEY_V, state);

        notifyModifiers(PRESSED);
        notifyV(PRESSED);
        notifyV(RELEASED);
        notifyModifiers(RELEASED);
    }

    // Returns false when the time is up or the paster is destroyed.
    async _waitUntil(condition, timeout) {
        const end = GLib.get_monotonic_time() + timeout * 1000;
        while (!this._destroyed) {
            if (condition())
                return true;
            if (GLib.get_monotonic_time() >= end)
                return false;
            await this._sleep(POLL_MS);
        }
        return false;
    }

    _sleep(ms) {
        return new Promise(resolve => {
            this._wake = resolve;
            this._timeoutId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, ms, () => {
                this._timeoutId = 0;
                resolve();
            });
        });
    }

    destroy() {
        this._destroyed = true;
        if (this._timeoutId) {
            GLib.source_remove(this._timeoutId);
            this._timeoutId = 0;
            // Lets a pending paste() finish instead of waiting for ever.
            this._wake();
        }
        // Removes the device now, and not when it is garbage collected.
        this._keyboard.run_dispose();
        this._keyboard = null;
    }
}
