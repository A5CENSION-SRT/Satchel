// SPDX-License-Identifier: GPL-3.0-or-later
//
// Pasting into real GTK apps, and the caret position.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {check, Input, report, runTest, sleep, waitFor, waitForWindow} from './harness.js';

const testDir = GLib.getenv('SATCHEL_TEST_DIR');
const platform = `file://${testDir}/../../src/extension/platform`;
const {ClipboardMonitor} = await import(`${platform}/clipboardMonitor.js`);
const {Paster} = await import(`${platform}/paster.js`);
const {Caret} = await import(`${platform}/caret.js`);

const input = new Input();
const isShiftDown = () => (global.get_pointer()[2] & Clutter.ModifierType.SHIFT_MASK) !== 0;

class Client {
    constructor(mode) {
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE});
        launcher.setenv('WAYLAND_DISPLAY', 'satchel-test', true);
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        this._mode = mode;
        this._process = launcher.spawnv(
            ['python3', GLib.build_filenamev([testDir, 'client.py']), mode]);
        this._stream = new Gio.DataInputStream({base_stream: this._process.get_stdout_pipe()});
        this.lines = [];
        this._readLine();
    }

    _readLine() {
        this._stream.read_line_async(GLib.PRIORITY_DEFAULT, null, (stream, result) => {
            const [line] = stream.read_line_finish_utf8(result);
            if (line === null)
                return;
            this.lines.push(line);
            this._readLine();
        });
    }

    async ready() {
        this.window = await waitForWindow(this._mode);
        await waitFor(() => global.display.focus_window === this.window, 'client focus');
        await waitFor(() => Main.inputMethod.currentFocus, 'text focus');
        await sleep(300);
    }

    get text() {
        return this.lines.findLast(line => line.startsWith('CLIENT text'))?.slice(12);
    }

    get keys() {
        return this.lines.filter(line => line.startsWith('CLIENT key')).map(line => line.slice(11));
    }

    async close() {
        this._process.force_exit();
        await waitFor(() => global.display.focus_window !== this.window, 'client to exit');
    }
}

// Takes the keyboard focus like the popup's search entry does.
async function usePopup() {
    const entry = new St.Entry({width: 200});
    Main.uiGroup.add_child(entry);
    const grab = Main.pushModal(entry);
    entry.grab_key_focus();
    await sleep(100);
    return () => {
        Main.popModal(grab);
        entry.destroy();
    };
}

function isPointer({x, y, height}) {
    const [pointerX, pointerY] = global.get_pointer();
    return height === 0 && x === pointerX && y === pointerY;
}

function holdKey(keyval, state) {
    input._keyboard.notify_keyval(GLib.get_monotonic_time(), keyval, state);
}

export function run() {
    return runTest(async () => {
        const monitor = new ClipboardMonitor({
            onClip: () => {}, isPaused: () => true, maxBytes: 1000,
        });
        const paster = new Paster({monitor});
        const caret = new Caret();

        check(!await paster.paste({text: 'nowhere'}), 'paste() tells when there is no window');

        input.move(5, 700);
        await sleep(50);
        check(isPointer(caret.getAnchor()), 'without a window the anchor is the pointer');

        const editor = new Client('editor');
        await editor.ready();

        const before = caret.getAnchor();
        check(before.height > 0, 'the anchor is the caret');
        await input.type('abc');
        await sleep(200);
        const after = caret.getAnchor();
        check(after.x > before.x && after.y === before.y, 'the caret follows typing');
        report('caret', before, after);

        const frame = editor.window.get_frame_rect();
        editor.window.move_frame(true, 800, 380);
        await sleep(200);
        const moved = caret.getAnchor();
        check(moved.x - after.x === 800 - frame.x && moved.y - after.y === 380 - frame.y,
            'the caret follows the window');
        await input.type('d');
        await sleep(200);
        Main.inputMethod.emit('cursor-location-changed',
            new Graphene.Rect().init(10, 10, 0, 17));
        check(isPointer(caret.getAnchor()), 'a caret outside the window is not used');
        await input.type('e');
        await sleep(200);

        let close = await usePopup();
        check(isPointer(caret.getAnchor()), 'the caret of a Shell entry is not used');
        close();
        editor.lines.length = 0;
        const pasted = await paster.paste({text: ' héllo 😀'});
        await sleep(200);
        check(editor.text === "'abcde héllo 😀'", 'single-line text arrives after the popup closes');
        check(pasted && editor.keys.length === 0, 'and is inserted without keys');

        await paster.paste({text: '\none\ntwo'});
        await sleep(200);
        check(editor.text === "'abcde héllo 😀\\none\\ntwo'", 'multi-line text arrives');
        check(editor.keys.at(-1) === 'v 4', 'with Ctrl+V');

        // Shift+Enter in the popup, with both keys still down.
        editor.lines.length = 0;
        close = await usePopup();
        holdKey(Clutter.KEY_Shift_L, Clutter.KeyState.PRESSED);
        await waitFor(isShiftDown, 'Shift to be down');
        close();
        let done = false;
        const held = paster.paste({text: '\nthree'}).then(() => (done = true));
        await sleep(400);
        check(!done && editor.text === undefined, 'a paste waits while Shift is held');
        holdKey(Clutter.KEY_Shift_L, Clutter.KeyState.RELEASED);
        check(await held, 'and is pasted when Shift is released');
        await sleep(200);
        check(editor.text?.endsWith("two\\nthree'"), 'with Ctrl+V');

        holdKey(Clutter.KEY_Shift_L, Clutter.KeyState.PRESSED);
        await waitFor(isShiftDown, 'Shift to be down');
        check(!await paster.paste({text: '\nnever'}), 'paste() gives up when Shift stays down');
        holdKey(Clutter.KEY_Shift_L, Clutter.KeyState.RELEASED);

        editor.lines.length = 0;
        paster.paste({text: '\n4'});
        paster.paste({text: '5'});
        await paster.paste({text: '\n6'});
        await sleep(200);
        check(editor.text?.endsWith("three\\n45\\n6'"), 'quick pastes keep their order');

        const long = 'x'.repeat(5000);
        await paster.paste({text: long});
        await sleep(300);
        check(editor.text?.endsWith(`6${long}'`), 'long single-line text arrives');

        const bytes = data => new GLib.Bytes(new TextEncoder().encode(data));
        const rich = [
            {mime: 'text/plain;charset=utf-8', bytes: bytes('rich')},
            {mime: 'text/html', bytes: bytes('<b>rich</b>')},
        ];
        editor.lines.length = 0;
        await paster.paste({text: 'rich', formats: rich});
        await sleep(200);
        check(editor.text?.endsWith("xrich'") && editor.keys.at(-1) === 'v 4',
            'rich text arrives with Ctrl+V');
        editor.lines.length = 0;
        await paster.paste({text: 'rich', formats: rich, plain: true});
        await sleep(200);
        check(editor.text?.endsWith("richrich'") && editor.keys.length === 0,
            'as plain text it is inserted without keys');

        editor.lines.length = 0;
        await paster.paste({text: '', formats: [{mime: 'image/png', bytes: bytes('png')}]});
        await sleep(200);
        check(editor.keys.at(-1) === 'v 4' && global.display.get_selection()
            .get_mimetypes(Meta.SelectionType.SELECTION_CLIPBOARD).join() === 'image/png',
        'an image is offered and pasted with Ctrl+V');

        await paster.paste({
            text: '/tmp/a b',
            formats: [{mime: 'text/uri-list', bytes: bytes('file:///tmp/a%20b\r\n')}],
        });
        await sleep(200);
        check(editor.text?.endsWith("file:///tmp/a%20b'"), 'a text field gets the address of a file');

        editor.lines.length = 0;
        check(!await paster.paste({text: 'only copied', clipboardOnly: true}) &&
            editor.lines.length === 0, 'clipboardOnly does not paste');
        await editor.close();

        const terminal = new Client('terminal');
        await terminal.ready();
        await paster.paste({text: 'ls\npwd'});
        await sleep(200);
        report('terminal keys', terminal.keys);
        check(terminal.keys.includes('V 5') && !terminal.keys.includes('v 4'),
            'a terminal gets Ctrl+Shift+V');
        await terminal.close();

        const password = new Client('password');
        await password.ready();
        await paster.paste({text: 'pass'});
        await sleep(200);
        check(password.text === "'pass'" && password.keys.at(-1) === 'v 4',
            'a password field gets a simulated paste');

        holdKey(Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
        const pending = paster.paste({text: 'too\nlate'});
        await sleep(100);
        paster.destroy();
        await pending;
        holdKey(Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
        await sleep(200);
        check(password.text === "'pass'", 'destroy() ends a waiting paste');
        caret.destroy();
        monitor.destroy();
    });
}
