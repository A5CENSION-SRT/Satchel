// SPDX-License-Identifier: GPL-3.0-or-later
//
// The shelf from the keyboard, and its helper process: when it stops, crashes
// or can't run.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {check, runTest, sleep, waitFor} from './harness.js';
import {
    createExtensionDir, createSettings, createShelfScene, getMargins, screenshot,
} from './shelfUtils.js';

export function run() {
    return runTest(async () => {
        const extensionPath = createExtensionDir();
        const {ShelfController} = await import(`file://${extensionPath}/platform/shelfController.js`);
        const {
            home, uri, picture, target, input, moveTo, drag, press,
            tray, trayShown, count, readList, writeList,
        } = await createShelfScene();

        const settings = createSettings({'shelf-on-hover': false});
        const pasted = [];
        const onPaste = uris => pasted.push(uris);
        const notes = [];
        const onNote = text => notes.push(text);
        let shelf = new ShelfController({extensionPath, settings, onPaste, onNote});
        const close = async () => {
            shelf.hide();
            await waitFor(() => !tray(), 'the tray to close');
        };
        const restart = async uris => {
            shelf.destroy();
            await waitFor(() => !tray(), 'the tray to close');
            writeList(uris);
            shelf = new ShelfController({extensionPath, settings, onPaste, onNote});
            shelf.toggle();
            await waitFor(trayShown, 'the tray');
            await sleep(300);
        };

        const names = Array.from({length: 6}, (_, i) => `Key ${i}.txt`);
        names.forEach(name => GLib.file_set_contents(`${home}/${name}`, name));
        const has = (...numbers) => JSON.stringify(readList()) ===
            JSON.stringify(numbers.map(n => uri(names[n])));

        // Stands in for a text editor.
        const opened = `${home}/opened`;
        const apps = `${GLib.get_user_data_dir()}/applications`;
        GLib.mkdir_with_parents(apps, 0o700);
        GLib.file_set_contents(`${home}/open.sh`, `#!/bin/sh\necho "$@" >> "${opened}"\n`);
        GLib.chmod(`${home}/open.sh`, 0o700);
        GLib.file_set_contents(`${apps}/open.desktop`,
            `[Desktop Entry]\nType=Application\nName=Open\nExec=${home}/open.sh %U\n`);
        GLib.file_set_contents(`${GLib.get_user_config_dir()}/mimeapps.list`,
            '[Default Applications]\ntext/plain=open.desktop\n');

        target.activate(global.get_current_time());
        await waitFor(() => target.has_focus(), 'the target to have focus');
        await restart(names.map(uri));
        check(tray().meta_window.has_focus(), 'the shortcut gives the tray the keyboard');

        await press('Return');
        await waitFor(() => GLib.file_test(opened, GLib.FileTest.EXISTS), 'a file to be opened');
        await sleep(100);
        check(new TextDecoder().decode(GLib.file_get_contents(opened)[1]) === `${home}/${names[0]}\n`,
            'Enter opens the focused item');
        // The second of up to six tiles.
        const {x: trayX, y: trayY, width: trayWidth} = tray().meta_window.get_frame_rect();
        await moveTo(trayX + trayWidth / 2 - 157, trayY + 85);
        for (const pressed of [true, false, true, false]) {
            input.button(pressed);
            await sleep(50);
        }
        await waitFor(() => new TextDecoder().decode(GLib.file_get_contents(opened)[1]).includes(names[1]),
            'a double click to open a file');
        check(true, 'a double click opens an item');
        await moveTo(trayX + 20, trayY + 25);
        await close();
        shelf.toggle();
        await waitFor(trayShown, 'the tray');
        await sleep(300);
        for (const key of ['Right', 'space', 'Right', 'Right', 'space'])
            await press(key);
        await screenshot('keyboard');
        await press('Control_L', 'Return');
        await waitFor(() => !tray(), 'the tray to close');
        check(pasted.length === 1 && pasted[0].join() === [uri(names[1]), uri(names[3])].join() &&
            target.has_focus(), 'Ctrl+Enter pastes the selected ones into the app');
        shelf.toggle();
        await waitFor(trayShown, 'the tray');
        await sleep(300);

        // Clicks and keys together, as in a file manager.
        const click = async number => {
            await moveTo(trayX + trayWidth / 2 + (number - 2.5) * 105, trayY + 85);
            input.button(true);
            await sleep(50);
            input.button(false);
            await sleep(100);
        };
        const holdControl = state => input._keyboard.notify_keyval(
            GLib.get_monotonic_time(), Clutter.KEY_Control_L, state);
        await click(4);
        holdControl(Clutter.KeyState.PRESSED);
        await click(1);
        holdControl(Clutter.KeyState.RELEASED);
        await press('Right');
        await press('space');
        pasted.length = 0;
        await press('Control_L', 'Return');
        await waitFor(() => !tray(), 'the tray to close');
        check(pasted[0].join() === [1, 2, 4].map(number => uri(names[number])).join(),
            'Ctrl adds a clicked item, and the arrows go on from there');
        await moveTo(trayX + 20, trayY + 200);

        shelf.toggle();
        await waitFor(trayShown, 'the tray');
        await sleep(300);
        for (const key of ['Right', 'space', 'Right', 'Right', 'space'])
            await press(key);
        await press('Delete');
        check(has(0, 2, 4, 5), 'arrows move and Space selects several, which Delete removes');
        await press('Delete');
        check(has(0, 2, 5), 'the next item has the focus after that');

        await press('Control_L', 'a');
        await sleep(300);
        const {x, y, width} = tray().meta_window.get_frame_rect();
        const [left, right] = await getMargins(x + 44, y + 85, width - 88, 1);
        check(left > 0 && Math.abs(left - right) <= 1, `the items are centred (${left} and ${right})`);
        await press('Control_L', 'c');
        await screenshot('copied');
        await press('Delete');
        check(has(), 'Ctrl+A selects everything');
        await press('Control_L', 'v');
        await waitFor(() => count() === 3, 'the copied files');
        check(has(0, 2, 5), 'Ctrl+C and Ctrl+V copy files');
        await press('Delete');
        check(has(0, 2), 'and the last one has the focus');

        const copy = (mime, bytes) => global.display.get_selection().set_owner(
            Meta.SelectionType.SELECTION_CLIPBOARD,
            Meta.SelectionSourceMemory.new(mime, new GLib.Bytes(bytes)));
        copy('image/png', GLib.file_get_contents(picture)[1]);
        await press('Control_L', 'v');
        await press('Control_L', 'v');
        await waitFor(() => count() === 4, 'two images');
        check(true, 'images added in the same second are both kept');
        copy('text/plain;charset=utf-8', new TextEncoder().encode('https://example.org/copied'));
        await press('Control_L', 'v');
        await waitFor(() => readList().at(-1) === 'https://example.org/copied', 'the link');
        check(true, 'a copied link can be added');

        await press('Escape');
        check(target.has_focus(), 'Esc gives the focus back at once');
        await waitFor(() => !tray(), 'the tray to close');

        // Notes and the clipboard, without dragging anything.
        const copyText = text => copy('text/plain;charset=utf-8', new TextEncoder().encode(text));
        const saveNote = async () => {
            const before = notes.length;
            await press('Control_L', 'Return');
            await waitFor(() => notes.length > before, 'a note');
            return notes.at(-1);
        };
        await restart([]);
        await screenshot('empty');
        await press('Control_L', 'n');
        await press('h');
        await press('i');
        await screenshot('note');
        check(await saveNote() === 'hi', 'Ctrl+N writes a note, which Ctrl+Enter saves');
        await press('Control_L', 'n');
        await press('Control_L', 'Return');
        await press('x');
        await press('Escape');
        await press('Control_L', 'n');
        await press('Control_L', 'Return');
        check(tray() && notes.length === 1, 'an empty note is not saved, and Esc discards one');
        copyText('pasted into a note');
        await press('Control_L', 'v');
        await sleep(200);
        check(await saveNote() === 'pasted into a note' && count() === 0,
            'Ctrl+V pastes into the note');
        await press('Control_L', 'n');
        await press('d');
        await close();
        shelf.toggle();
        await waitFor(trayShown, 'the tray');
        await sleep(300);
        await press('Control_L', 'n');
        check(await saveNote() === 'd', 'closing the shelf keeps what was typed');

        // The buttons, while the app has the keyboard. Their places are from the
        // middle of an empty tray.
        const NEW_NOTE = 51;
        const PASTE_FROM_CLIPBOARD = 235;
        const clickButton = async fromMiddle => {
            target.activate(global.get_current_time());
            await waitFor(() => target.has_focus(), 'the app to have the keyboard');
            const frame = tray().meta_window.get_frame_rect();
            await moveTo(frame.x + frame.width / 2 + fromMiddle, frame.y + frame.height / 2);
            input.button(true);
            await sleep(50);
            input.button(false);
        };
        notes.length = 0;
        copyText('copied words');
        await clickButton(PASTE_FROM_CLIPBOARD);
        await waitFor(() => notes.length === 1, 'the clipboard');
        check(notes[0] === 'copied words', 'a button adds the clipboard');
        copy('x-kde-passwordManagerHint', new TextEncoder().encode('secret'));
        await clickButton(PASTE_FROM_CLIPBOARD);
        await sleep(400);
        check(notes.length === 1 && count() === 0, 'a password is not kept');
        await sleep(2500); // The message about it covers the buttons.
        await clickButton(NEW_NOTE);
        await waitFor(() => tray().meta_window.has_focus(), 'the keyboard for a note');
        await press('z');
        check(await saveNote() === 'z', 'a button starts a note');
        await close();

        // Opened with the pointer, the shelf only borrows the keyboard.
        settings.values['shelf-on-hover'] = true;
        target.activate(global.get_current_time());
        await waitFor(() => target.has_focus(), 'the app to have the keyboard');
        shelf._onClockPushed();
        await waitFor(trayShown, 'the tray');
        await sleep(300);
        copyText('borrowed');
        await clickButton(PASTE_FROM_CLIPBOARD);
        await waitFor(() => notes.at(-1) === 'borrowed', 'the clipboard');
        await waitFor(() => target.has_focus(), 'the keyboard to go back');
        check(true, 'and gives it back to the app');
        settings.values['shelf-on-hover'] = false;
        await close();

        // The shortcut, pressed while something is dragged.
        await drag(0);
        shelf.toggle();
        await waitFor(trayShown, 'the tray');
        check(!tray().meta_window.has_focus(), 'it takes no focus during a drag');
        input.button(false);
        await restart([]);
        await close();

        // Stopping when it is not needed.
        shelf.destroy();
        writeList([]);
        shelf = new ShelfController({extensionPath, settings, idleTime: 400});
        for (let i = 0; i < 3; i++) {
            shelf.toggle();
            await waitFor(trayShown, 'the tray');
            await sleep(600);
            check(shelf._helper && trayShown(), 'the helper runs while the tray is open');
            await close();
            await waitFor(() => !shelf._helper, 'the helper to stop');
        }
        check(!shelf._isOpen, 'a helper that is not used stops');
        await drag(0);
        await sleep(600);
        check(shelf._helper, 'it is kept during a drag');
        input.button(false);
        await waitFor(() => !shelf._helper, 'the helper to stop');

        shelf.destroy();
        writeList([uri('Key 0.txt')]);
        shelf = new ShelfController({extensionPath, settings, idleTime: 400});
        settings.values['shelf-on-hover'] = true;
        shelf._ensureHelper();
        await waitFor(() => shelf._helper?.isReady, 'the helper');
        await sleep(600);
        check(shelf._helper && !tray(), 'it is kept ready while the pointer can open the shelf');
        settings.values['shelf-on-hover'] = false;
        shelf.toggle();
        await waitFor(trayShown, 'the tray');
        await press('Control_L', 'c');
        await press('Delete');
        await close();
        await sleep(600);
        check(count() === 0 && shelf._helper, 'and while the clipboard holds one from there');
        global.display.get_selection().set_owner(Meta.SelectionType.SELECTION_CLIPBOARD,
            Meta.SelectionSourceMemory.new('text/plain', new GLib.Bytes([65])));
        await waitFor(() => !shelf._helper, 'the helper to stop');
        check(shelf._crashes === 0, 'none of this counts as a crash');
        shelf.destroy();

        shelf = new ShelfController({extensionPath, settings});
        shelf.toggle();
        await waitFor(trayShown, 'the tray');
        // A crash allows one restart.
        shelf._helper.process.force_exit();
        await waitFor(() => !shelf._helper, 'the crash to be noticed');
        shelf.toggle();
        await waitFor(trayShown, 'the tray after a crash');
        check(true, 'the helper restarts once');
        shelf._helper.process.force_exit();
        await waitFor(() => !shelf._helper && !tray(), 'the second crash to be noticed');
        shelf.toggle();
        await sleep(300);
        check(!shelf._helper, 'but not twice');
        shelf.destroy();

        // Helpers that can't run.
        const messages = [];
        Main.messageTray.getSources().forEach(source => source.destroy());
        const id = Main.messageTray.connect('source-added', (_tray, added) =>
            added.connect('notification-added', (_source, {title}) => messages.push(title)));
        const programs = {
            fails: 'import System from "system"; System.exit(1);',
            hangs: 'import GLib from "gi://GLib"; new GLib.MainLoop(null, false).run();',
        };
        for (const [name, program] of Object.entries(programs)) {
            const path = `${home}/${name}`;
            GLib.mkdir_with_parents(`${path}/shelf`, 0o700);
            GLib.file_set_contents(`${path}/shelf/shelf.js`, program);
            shelf = new ShelfController({extensionPath: path, settings});
            messages.length = 0;
            await drag(0);
            await moveTo(500, 60);
            await sleep(500);
            await moveTo(500, 600);
            input.button(false);
            await sleep(300);
            check(messages.length === 0 && !tray(), `a helper that ${name} is not reported during a drag`);

            shelf.show();
            // Skips the wait for a window.
            const openId = shelf._timeouts.ids.get('open');
            if (openId)
                GLib.MainContext.default().find_source_by_id(openId).set_ready_time(0);
            await waitFor(() => messages.length === 1, 'the message');
            shelf.toggle();
            shelf.show();
            await sleep(300);
            check(messages.length === 1 && !shelf._helper && !shelf._isOpen,
                `a helper that ${name} is reported once when the shelf is asked for`);
            shelf.destroy();
        }
        Main.messageTray.disconnect(id);

        // destroy() at bad moments.
        for (const delay of [0, 30, 250, 500]) {
            shelf = new ShelfController({extensionPath, settings});
            shelf.toggle();
            await sleep(delay);
            const {process: helper} = shelf._helper;
            shelf.destroy();
            await waitFor(() => !helper.get_identifier() && !tray(), 'the helper to stop');
        }
        shelf = new ShelfController({extensionPath, settings});
        await drag(0);
        await moveTo(500, 60);
        shelf.destroy();
        await moveTo(500, 80);
        input.button(false);
        await sleep(300);
        check(!tray(), 'destroy() while starting and while dragging');
    });
}
