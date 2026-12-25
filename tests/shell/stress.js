// SPDX-License-Identifier: GPL-3.0-or-later
//
// needs: extension
//
// Large clips and a full history: nothing may be lost, cut short or freeze the
// desktop.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {check, isQuick, Input, report, runTest, sleep, waitFor, waitForWindow} from './harness.js';

const UUID = 'satchel@a5cension-srt.github.io';
const input = new Input();

const LARGE = [
    ['F1', '10,000 words in one line'],
    ['F2', '10,000 words in 834 lines'],
    ['F3', '120,000 words'],
    ['F4', 'small 4K image'],
    ['F5', 'large 4K image'],
    ['F6', 'largest 4K image'],
];

// Measures the longest time in ms for which the Shell did nothing else.
async function longestStall(callback) {
    let last = GLib.get_monotonic_time();
    let longest = 0;
    const id = GLib.timeout_add(GLib.PRIORITY_HIGH, 1, () => {
        const now = GLib.get_monotonic_time();
        longest = Math.max(longest, now - last);
        last = now;
        return GLib.SOURCE_CONTINUE;
    });
    await callback();
    GLib.source_remove(id);
    return Math.round(longest / 1000);
}

async function press(...keys) {
    input.press(...keys);
    await sleep(150);
}

class Client {
    constructor() {
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE});
        launcher.setenv('WAYLAND_DISPLAY', 'satchel-test', true);
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        this._process = launcher.spawnv(['python3', GLib.build_filenamev(
            [GLib.getenv('SATCHEL_TEST_DIR'), 'stress_client.py'])]);
        this._stream = new Gio.DataInputStream({base_stream: this._process.get_stdout_pipe()});
        this.lines = [];
        this._readLine();
    }

    _readLine() {
        this._stream.read_line_async(GLib.PRIORITY_DEFAULT, null, (stream, result) => {
            const [line] = stream.read_line_finish_utf8(result);
            if (line === null)
                return;
            this.lines.push(line.replace('CLIENT ', ''));
            this._readLine();
        });
    }

    async ready() {
        // It makes its pictures first.
        await waitFor(() => this.lines.length > 0, 'the pictures', 20000);
        const window = await waitForWindow('stress');
        window.activate(global.get_current_time());
        await waitFor(() => Main.inputMethod.currentFocus, 'text focus');
        this.copies = new Map(this.lines.filter(line => line.startsWith('copy'))
            .map(line => [line.split(' ')[1], line.split(' ').slice(2).join(' ')]));
    }

    // Presses a key until the client reports the expected checksum.
    async reports(key, kind, expected) {
        for (let i = 0; i < 20; i++) {
            await press(key);
            if (this.lines.includes(`${kind} ${expected}`))
                return true;
        }
        return false;
    }

    exit() {
        this._process.force_exit();
    }
}

function digest(bytes) {
    return `${bytes.get_size()} ${GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes)}`;
}

// 1000 different clips of every kind that has text.
async function fill(store) {
    const samples = [
        i => `Meeting note number ${i}`,
        i => `https://example.org/page/${i}?q=satchel`,
        i => `person${i}@example.org`,
        i => `+91 98765 ${10000 + i}`,
        i => `#${(i * 4099 % 0xffffff).toString(16).padStart(6, '0')}`,
        i => `function f${i}() {\n    return ${i};\n}\n`.repeat(20),
        i => `नमस्ते ${i} 😀 مرحبا שלום 你好`,
        i => ' '.repeat(i % 50) + `{"id": ${i}}`,
        i => `${'long line without any space'.repeat(200)}${i}`,
        i => `${i}`,
    ];
    for (let i = 0; i < 1000; i++)
        await store.add({text: samples[i % samples.length](i), formats: []});
}

export function run() {
    return runTest(async () => {
        const extension = await waitFor(() => Main.extensionManager.lookup(UUID), 'extension');
        await waitFor(() => extension.stateObj?._monitor, 'extension to start');
        const {_store: store, _popup: popup, _settings: settings} = extension.stateObj;

        const client = new Client();
        await client.ready();

        for (const [key, name] of LARGE) {
            const expected = client.copies.get(key);
            const count = store.clips.length;
            const copyStall = await longestStall(async () => {
                input.press(Clutter[`KEY_${key}`]);
                await waitFor(() => store.clips.length > count, `${name} to be recorded`);
                await sleep(700);
            });
            const [clip] = store.clips;
            const [format] = await store.readFormats(clip.id);
            check(digest(format.bytes) === expected, `${name}: recorded exactly`);

            const isImage = clip.kind === 'image';
            if (isImage)
                check(clip.width === 3840 && clip.height === 2160, `${name}: size is known`);

            await press(Clutter.KEY_F9);
            const openStall = await longestStall(async () => {
                await press(Clutter.KEY_Super_L, Clutter.KEY_x);
                await sleep(500);
            });
            check(popup.isOpen, `${name}: the popup opens`);
            const pasteStall = await longestStall(async () => {
                await press(Clutter.KEY_Return);
                await sleep(300);
            });
            const arrived = await client.reports(
                isImage ? Clutter.KEY_F11 : Clutter.KEY_F10, isImage ? 'image' : 'text', expected);
            check(arrived, `${name}: arrives exactly`);
            report(`${name}: ${expected.split(' ')[0]} bytes, longest stall in ms:`,
                {copyStall, openStall, pasteStall});
            check(isQuick(Math.max(copyStall, openStall, pasteStall), 100), `${name}: no freeze`);
        }

        settings.set_int('max-clip-size', 4);
        const before = store.clips.length;
        await press(Clutter.KEY_F4);
        await sleep(1500);
        check(store.clips.length === before, 'an image over the limit is left out');
        client.exit();

        settings.set_int('history-limit', 1000);
        await fill(store);
        await store.flush();
        check(store.clips.length === 1000, 'a history of 1000 clips is kept');
        const kinds = new Set(store.clips.map(({kind}) => kind));
        report('kinds', [...kinds]);

        System.gc();
        const stalls = {};
        stalls.open = await longestStall(async () => {
            await press(Clutter.KEY_Super_L, Clutter.KEY_x);
            await sleep(500);
        });
        stalls.type = await longestStall(async () => {
            await input.type('satchel');
            await sleep(300);
        });
        await press(Clutter.KEY_Escape);
        stalls.skim = await longestStall(async () => {
            for (let i = 0; i < 100; i++) {
                input.press(Clutter.KEY_Down);
                await sleep(16);
            }
        });
        stalls.pin = await longestStall(async () => {
            await press(Clutter.KEY_Control_L, Clutter.KEY_p);
            await sleep(300);
        });
        stalls.remove = await longestStall(async () => {
            await press(Clutter.KEY_Delete);
            await store.flush();
        });
        // Keeps the count at 1000.
        await store.add({text: 'one more', formats: []});
        await press(Clutter.KEY_Escape);
        await press(Clutter.KEY_Escape);
        report('1000 clips, longest stall in ms:', stalls);
        check(isQuick(Math.max(...Object.values(stalls)), 100), '1000 clips: no freeze');

        const ids = store.clips.map(({id}) => id).join();
        Main.extensionManager.disableExtension(UUID);
        await sleep(300);
        const start = GLib.get_monotonic_time();
        Main.extensionManager.enableExtension(UUID);
        await waitFor(() => extension.stateObj?._monitor, 'extension to start again');
        report('loading 1000 clips took ms', Math.round((GLib.get_monotonic_time() - start) / 1000));
        check(extension.stateObj._store.clips.map(({id}) => id).join() === ids,
            'all 1000 clips are back after a restart');
    });
}
