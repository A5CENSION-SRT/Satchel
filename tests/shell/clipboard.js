// SPDX-License-Identifier: GPL-3.0-or-later
//
// Recording copies made by a real GTK app, and putting clips back.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';
import System from 'system';

import {check, Input, report, runTest, sleep, waitFor, waitForWindow} from './harness.js';

const testDir = GLib.getenv('SATCHEL_TEST_DIR');
const {ClipboardMonitor} = await import(
    `file://${testDir}/../../src/extension/platform/clipboardMonitor.js`);

const TEXT = 'text/plain;charset=utf-8';
const CLIPBOARD = Meta.SelectionType.SELECTION_CLIPBOARD;
const selection = global.display.get_selection();
const input = new Input();

// harness.js starts clients through Meta.WaylandClient, which keeps their
// connection open after they exit. Here the exit matters.
async function startClient() {
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE});
    launcher.setenv('WAYLAND_DISPLAY', 'satchel-test', true);
    launcher.setenv('GDK_BACKEND', 'wayland', true);
    const process = launcher.spawnv(
        ['python3', GLib.build_filenamev([testDir, 'client.py']), 'clipboard']);
    const lines = [];
    const stream = new Gio.DataInputStream({base_stream: process.get_stdout_pipe()});
    const readLine = () => stream.read_line_async(GLib.PRIORITY_DEFAULT, null, (_stream, result) => {
        const [line] = stream.read_line_finish_utf8(result);
        if (line === null)
            return;
        lines.push(line);
        readLine();
    });
    readLine();
    const window = await waitForWindow('clipboard');
    await waitFor(() => global.display.focus_window === window, 'client focus');
    await sleep(300);
    return lines;
}

async function stopClient() {
    input.press(Clutter.KEY_F12);
    await waitFor(() => !global.display.focus_window, 'client to exit');
    await sleep(300);
}

// Offers its value both as the text and under another name.
const DoubleSource = GObject.registerClass(
class DoubleSource extends Meta.SelectionSourceMemory {
    constructor(value, mime) {
        super();
        this._value = value;
        this._mime = mime;
    }

    vfunc_get_mimetypes() {
        return [TEXT, this._mime];
    }

    vfunc_read_finish() {
        return Gio.MemoryInputStream.new_from_bytes(bytes(this._value));
    }
});

function bytes(text) {
    return new GLib.Bytes(new TextEncoder().encode(text));
}

function string(value) {
    return new TextDecoder().decode(value.toArray());
}

export function run() {
    return runTest(async () => {
        const clips = [];
        let paused = false;
        const monitor = new ClipboardMonitor({
            onClip: clip => clips.push(clip),
            isPaused: () => paused,
            maxBytes: 100_000,
        });
        const press = async key => {
            clips.length = 0;
            input.press(key);
            await sleep(400);
        };
        const mimes = () => clips[0]?.formats.map(({mime}) => mime).join(' ');

        let lines = await startClient();

        await press(Clutter.KEY_F1);
        check(clips.length === 1 && clips[0].text === 'rich clip', 'one copy gives one clip');
        check(mimes() === TEXT, 'formatting is left out, as it could not be pasted');
        check(clips[0].app !== '', 'the source app is named');

        await press(Clutter.KEY_F2);
        check(clips.length === 0, 'a secret copy is skipped');
        await press(Clutter.KEY_F3);
        check(clips[0]?.text === '' && mimes() === 'image/png', 'one image format is recorded');
        await press(Clutter.KEY_F4);
        check(clips.length === 0, 'a copy over the size limit is skipped');
        await press(Clutter.KEY_F5);
        check(clips[0]?.text === '/tmp/a b\n/tmp/c', 'copied files give their paths');
        check(mimes() === `${TEXT} text/uri-list x-special/gnome-copied-files`, 'file formats');

        paused = true;
        await press(Clutter.KEY_F1);
        check(clips.length === 0, 'nothing is recorded while paused');
        paused = false;

        clips.length = 0;
        input.press(Clutter.KEY_F1);
        await sleep(60);
        input.press(Clutter.KEY_F3);
        await sleep(400);
        check(clips.length === 2, 'two copies 60 ms apart are both recorded');

        // Mutter puts the text of an app that exited back without its secret mark.
        await press(Clutter.KEY_F2);
        await stopClient();
        check(selection.get_mimetypes(CLIPBOARD).join() === TEXT, 'Mutter kept the secret text');
        check(clips.length === 0, 'a secret is not recorded when its app exits');

        await startClient();
        paused = true;
        await press(Clutter.KEY_F1);
        paused = false;
        await stopClient();
        check(clips.length === 0, 'a copy made while paused is not recorded when its app exits');

        await startClient();
        await press(Clutter.KEY_F1);
        await stopClient();
        check(clips.length === 1, 'a recorded copy is not recorded again when its app exits');

        // As the Shell's screenshot tool does.
        clips.length = 0;
        St.Clipboard.get_default().set_content(St.ClipboardType.CLIPBOARD, 'image/png', bytes('png'));
        await waitFor(() => clips.length > 0, 'the image');
        check(clips.length === 1, 'an image copied by the Shell is recorded');

        // Otherwise pasting from the history would move the files, maybe days later.
        clips.length = 0;
        selection.set_owner(CLIPBOARD, new DoubleSource(
            'cut\nfile:///tmp/cut%20me', 'x-special/gnome-copied-files'));
        await waitFor(() => clips.length > 0, 'the files');
        check(string(clips[0].formats[1].bytes) === 'copy\nfile:///tmp/cut%20me',
            'files that were cut are kept as copied');

        for (const [value, count] of [['secret', 0], ['public', 1]]) {
            clips.length = 0;
            selection.set_owner(CLIPBOARD, new DoubleSource(value, 'x-kde-passwordManagerHint'));
            await sleep(600);
            check(clips.length === count, `a copy marked "${value}" gives ${count} clips`);
        }

        clips.length = 0;
        await monitor.setClip([
            {mime: 'text/html', bytes: bytes('<i>back</i>')},
            {mime: TEXT, bytes: bytes('back ✓')},
        ]);
        await sleep(200);
        check(clips.length === 0, 'setClip() is not recorded');

        lines = await startClient();
        for (let i = 0; i < 20; i++) {
            input.press(Clutter.KEY_F11);
            System.gc();
            await sleep(30);
        }
        await sleep(300);
        report('client saw', lines.find(line => line.startsWith('CLIENT offered')));
        for (const mime of [TEXT, 'text/plain', 'UTF8_STRING']) {
            const read = lines.filter(line => line === `CLIENT read ${mime} b'back \\xe2\\x9c\\x93'`);
            check(read.length === 20, `a GTK app reads the clip as ${mime}`);
        }

        await monitor.setClip([
            {mime: TEXT, bytes: bytes('/tmp/a')},
            {mime: 'text/uri-list', bytes: bytes('file:///tmp/a\r\n')},
        ]);
        await sleep(100);
        lines.length = 0;
        input.press(Clutter.KEY_F11);
        await sleep(300);
        for (const mime of ['text/uri-list', TEXT]) {
            check(lines.includes(`CLIENT read ${mime} b'file:///tmp/a'`),
                `a file is offered as ${mime}`);
        }

        clips.length = 0;
        input.press(Clutter.KEY_F4);
        monitor.destroy();
        await sleep(300);
        input.press(Clutter.KEY_F1);
        await sleep(300);
        check(clips.length === 0, 'nothing is recorded after destroy()');
    });
}
