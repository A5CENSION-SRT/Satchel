// SPDX-License-Identifier: GPL-3.0-or-later
//
// Which key does what. The popup supplies the actions.

import Clutter from 'gi://Clutter';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const LINES_PER_PAGE = 5;

const ENTER_KEYS = [Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_ISO_Enter];
const TAB_KEYS = [Clutter.KEY_Tab, Clutter.KEY_ISO_Left_Tab];
const ALT_KEYS = [Clutter.KEY_Alt_L, Clutter.KEY_Alt_R, Clutter.KEY_Meta_L];

// Digits are matched by key code, as Shift or a French layout changes the symbol.
const KEYCODE_1 = 10;
const KEYCODE_0 = 19;

// US letter rows as [code of the first key, letters].
const LATIN_KEYS = [[24, 'qwertyuiop'], [38, 'asdfghjkl'], [52, 'zxcvbnm']];

// In lower case. A non-Latin layout falls back to the US letter on that key.
function getChar(event) {
    // Lower case, so that Caps Lock does not change the match.
    const char = String.fromCodePoint(
        Clutter.keysym_to_unicode(event.get_key_symbol())).toLowerCase();
    if (/[\0-\x7f]/.test(char))
        return char;
    const code = event.get_key_code();
    const [first, letters] = LATIN_KEYS.findLast(([start]) => code >= start) ?? [0, ''];
    return letters[code - first] ?? char;
}

export function isAlt(event) {
    return ALT_KEYS.includes(event.get_key_symbol());
}

// An action returns false when it has no use for the key, which then edits the text.
export function handleKeyPress(event, mode, actions) {
    // Letters reach an entry only after a round trip through IBus. Enter has to take it
    // too, or it would overtake them. The Shell sends unused events again.
    const isFromInputMethod = (event.get_flags() & Clutter.EventFlags.FLAG_INPUT_METHOD) !== 0;
    if (!['qr', 'confirm'].includes(mode) && Main.inputMethod._context && !isFromInputMethod)
        return Clutter.EVENT_PROPAGATE;

    const symbol = event.get_key_symbol();
    const state = event.get_state();
    const run = findAction({
        symbol,
        char: getChar(event),
        code: event.get_key_code(),
        ctrl: (state & Clutter.ModifierType.CONTROL_MASK) !== 0,
        alt: (state & Clutter.ModifierType.MOD1_MASK) !== 0,
        shift: (state & Clutter.ModifierType.SHIFT_MASK) !== 0,
    }, mode, actions);
    if (!run || run() === false)
        return Clutter.EVENT_PROPAGATE;
    return Clutter.EVENT_STOP;
}

function findAction(key, mode, actions) {
    if (key.symbol === Clutter.KEY_Escape)
        return actions.goBack;

    const resize = key.ctrl ? findResizeAction(key, actions) : null;
    if (resize)
        return resize;

    switch (mode) {
    case 'qr':
        return key.ctrl && key.char === 'q' ? actions.goBack : null;
    case 'confirm':
        return [...TAB_KEYS, Clutter.KEY_Left, Clutter.KEY_Right].includes(key.symbol)
            ? actions.switchButton : null;
    case 'form':
        return findFormAction(key, actions);
    case 'search':
        if (key.ctrl)
            return findControlAction(key, actions);
        return findSearchAction(key, actions) ?? findListAction(key, actions);
    default:
        return findListAction(key, actions);
    }
}

function findResizeAction({char, code, shift}, actions) {
    if (char === '+' || char === '=')
        return () => actions.resize(1);
    if (char === '-')
        return () => actions.resize(-1);
    if (char === '0' || (code === KEYCODE_0 && !shift))
        return () => actions.resize(0);
    return null;
}

function findFormAction({symbol, shift}, actions) {
    if (ENTER_KEYS.includes(symbol))
        return () => actions.saveForm(shift);
    if (TAB_KEYS.includes(symbol))
        return actions.switchField;
    return null;
}

function findControlAction({symbol, char, shift}, actions) {
    if (ENTER_KEYS.includes(symbol))
        return actions.keepNote;
    if (symbol === Clutter.KEY_Page_Up)
        return () => actions.switchEmojiGroup(-1);
    if (symbol === Clutter.KEY_Page_Down)
        return () => actions.switchEmojiGroup(1);
    if (symbol === Clutter.KEY_Home)
        return () => actions.moveLines(-Infinity);
    if (symbol === Clutter.KEY_End)
        return () => actions.moveLines(Infinity);
    if (symbol === Clutter.KEY_Delete)
        return shift ? actions.clearHistory : null;
    return {
        ',': actions.showSettings,
        'f': actions.openFilters,
        'i': actions.togglePreview,
        'k': actions.openActions,
        'n': actions.newQuill,
        // An entry can't undo typing, so this is free.
        'z': actions.undo,
    }[char] ?? (() => actions.runCommand(char));
}

function findSearchAction({symbol, code, alt, shift}, actions) {
    if (TAB_KEYS.includes(symbol))
        return () => actions.switchTab(shift ? -1 : 1);
    if (symbol === Clutter.KEY_Delete)
        return actions.remove;
    if (ALT_KEYS.includes(symbol))
        return () => actions.showNumbers(true);
    if (shift && !alt && symbol === Clutter.KEY_Up)
        return () => actions.extendMarks(-1);
    if (shift && !alt && symbol === Clutter.KEY_Down)
        return () => actions.extendMarks(1);
    if (!alt)
        return null;

    if (symbol === Clutter.KEY_Up)
        return () => actions.reorder(-1);
    if (symbol === Clutter.KEY_Down)
        return () => actions.reorder(1);
    const index = symbol >= Clutter.KEY_KP_1 && symbol <= Clutter.KEY_KP_9
        ? symbol - Clutter.KEY_KP_1 : code - KEYCODE_1;
    return index >= 0 && index < 9 ? () => actions.quickPick(index, shift) : null;
}

function findListAction({symbol, shift}, actions) {
    if (ENTER_KEYS.includes(symbol))
        return () => actions.activate(shift);
    // Tab must not move the focus away from the entry.
    if (TAB_KEYS.includes(symbol))
        return () => {};

    switch (symbol) {
    case Clutter.KEY_Up:
        return () => actions.moveLines(-1);
    case Clutter.KEY_Down:
        return () => actions.moveLines(1);
    case Clutter.KEY_Page_Up:
        return shift ? () => actions.scrollPreview(-1) : () => actions.moveLines(-LINES_PER_PAGE);
    case Clutter.KEY_Page_Down:
        return shift ? () => actions.scrollPreview(1) : () => actions.moveLines(LINES_PER_PAGE);
    case Clutter.KEY_Left:
        return shift ? null : () => actions.moveSideways(-1);
    case Clutter.KEY_Right:
        return shift ? null : () => actions.moveSideways(1);
    default:
        return null;
    }
}
