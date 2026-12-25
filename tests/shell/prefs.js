// SPDX-License-Identifier: GPL-3.0-or-later
//
// needs: extension
//
// The settings window with the installed extension. GTK can't run inside the
// Shell, so prefsClient.js opens the window in a process of its own. It prints
// its results, and what it needs the Shell to do, one per line.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {check, Input, report, runTest, sleep, waitFor} from './harness.js';

Gio._promisify(Gio.DataInputStream.prototype, 'read_line_async');
Gio._promisify(Gio.Subprocess.prototype, 'wait_async');

const UUID = 'satchel@a5cension-srt.github.io';

function startClient() {
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE});
    launcher.setenv('WAYLAND_DISPLAY', 'satchel-test', true);
    launcher.setenv('GDK_BACKEND', 'wayland', true);
    // For the library that GNOME's own preferences process uses.
    launcher.setenv('GI_TYPELIB_PATH', '/usr/lib/gnome-shell/girepository-1.0', true);
    launcher.setenv('LD_LIBRARY_PATH', '/usr/lib/gnome-shell', true);
    return launcher.spawnv(['gjs', '-m',
        GLib.build_filenamev([GLib.getenv('SATCHEL_TEST_DIR'), 'prefsClient.js']), UUID]);
}

export function run() {
    return runTest(async () => {
        const manager = Main.extensionManager;
        const extension = await waitFor(() => manager.lookup(UUID), 'extension');
        await waitFor(() => extension.stateObj?._monitor, 'extension to start');

        const store = extension.stateObj._store;
        for (const [index, name] of ['portrait', 'face'].entries()) {
            const picture = await store.add(
                {text: '', formats: [{mime: 'image/png', bytes: new GLib.Bytes([index])}]});
            store.setTag(picture.id, name);
        }
        await store.add({text: 'unpinned', formats: []});
        await store.addNote('a note');

        const input = new Input();
        const commands = {
            press: keys => input.press(...keys.split(' ').map(key => Clutter[`KEY_${key}`])),
            // The Shell asks whether an app may receive the system's shortcuts.
            allow: async () => {
                await waitFor(() => Main.modalCount > 0, 'question about shortcuts');
                await sleep(300);
                input.press(Clutter.KEY_Return);
                await waitFor(() => Main.modalCount === 0, 'question to close');
            },
            disable: () => {
                check(store.canUndo, 'clearing the history can be undone');
                manager.disableExtension(UUID);
            },
            enable: () => manager.enableExtension(UUID),
            ok: name => check(true, name),
            fail: name => check(false, name),
        };

        const client = startClient();
        const output = new Gio.DataInputStream({base_stream: client.get_stdout_pipe()});
        for (;;) {
            const [line] = await output.read_line_async(GLib.PRIORITY_DEFAULT, null);
            if (line === null)
                break;
            const [, command, argument] = new TextDecoder().decode(line).match(/^(\w*) ?(.*)$/);
            if (commands[command])
                await commands[command](argument);
            else
                report(command, argument);
        }
        await client.wait_async(null);
        check(client.get_successful(), 'the settings window ran to the end');

        const {clips} = extension.stateObj._store;
        check(clips.some(clip => clip.note), 'the note survived clearing the history');
        check(!clips.some(clip => !clip.pinned), 'the history is empty');
    });
}
