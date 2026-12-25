// SPDX-License-Identifier: GPL-3.0-or-later
//
// needs: extension
//
// The installed extension as a user meets it: shortcuts, real key presses and
// a real app.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {check, Input, report, runTest, sleep, spawnClient, waitFor, waitForWindow} from './harness.js';

const UUID = 'satchel@a5cension-srt.github.io';
const {KEY_Super_L: SUPER, KEY_Shift_L: SHIFT, KEY_Control_L: CTRL} = Clutter;
const input = new Input();
const clipboard = St.Clipboard.get_default();

function clipboardText() {
    return new Promise(resolve => {
        clipboard.get_text(St.ClipboardType.CLIPBOARD, (_clipboard, text) => resolve(text));
    });
}

async function copy(text) {
    clipboard.set_text(St.ClipboardType.CLIPBOARD, text);
    await sleep(150);
}

async function press(...keys) {
    input.press(...keys);
    await sleep(200);
}

export function run() {
    return runTest(async () => {
        const manager = Main.extensionManager;
        const extension = await waitFor(() => manager.lookup(UUID), 'extension');
        await waitFor(() => extension.stateObj?._monitor, 'extension to start');
        check(!extension.error, `no error on enable ${extension.error ?? ''}`);
        const satchel = extension.stateObj;

        const client = spawnClient('editor');
        const window = await waitForWindow('editor');
        window.activate(global.get_current_time());
        await waitFor(() => Main.inputMethod.currentFocus, 'text focus');
        await sleep(300);

        // Clipboard: Super+X, choose with the arrows, paste.
        await copy('first clip');
        await copy('second clip');
        await copy('+91 98765 43210');
        check(satchel._store.clips.length === 3, 'three copies are recorded');
        await press(SUPER, Clutter.KEY_x);
        check(satchel._popup.isOpen, 'Super+X opens the popup');
        await press(Clutter.KEY_Down);
        await press(Clutter.KEY_Return);
        check(!satchel._popup.isOpen, 'Enter closes the popup');
        await sleep(300);
        check(await clipboardText() === 'second clip', 'the chosen clip is on the clipboard');
        check(satchel._store.clips.length === 3, 'pasting does not record the clip again');

        // Quill: make an entry with the keyboard, then find it by name.
        await press(SUPER, Clutter.KEY_period);
        check(satchel._popup.isOpen, 'Super+. opens the popup');
        await press(CTRL, Clutter.KEY_n);
        await input.type('address');
        await press(Clutter.KEY_Tab);
        await input.type('Baker Street');
        await press(Clutter.KEY_Return);
        await waitFor(() => satchel._store.clips.some(clip => clip.tag === 'address'), 'Quill entry');
        await press(Clutter.KEY_Escape);
        await press(Clutter.KEY_Escape);
        check(!satchel._popup.isOpen, 'Esc closes the popup');
        await press(SUPER, Clutter.KEY_period);
        await input.type('add');
        await press(Clutter.KEY_Return);
        await sleep(300);
        check(await clipboardText() === 'Baker Street', 'typing part of a name finds the entry');

        // Emoji.
        await press(SUPER, Clutter.KEY_period);
        await input.type('sad');
        await press(Clutter.KEY_Return);
        await sleep(300);
        check(Object.keys(satchel._emoji.usage).length === 1, 'the use of the emoji is counted');
        report('emoji for "sad"', satchel._emoji.usage);
        await input.type('party');
        await press(Clutter.KEY_Return);
        await sleep(200);
        check(satchel._popup.isOpen && await clipboardText() === '🎉',
            'several emoji go in without opening it again');
        await press(Clutter.KEY_Escape);
        check(!satchel._popup.isOpen, 'Esc closes it at once');

        // Enter must not overtake the letters before it, however fast they come.
        satchel._store.addQuill('zebra', 'stripes');
        let found = 0;
        for (let i = 0; i < 15; i++) {
            await press(SUPER, Clutter.KEY_period);
            for (const key of 'zebra')
                input.press(Clutter[`KEY_${key}`]);
            await press(Clutter.KEY_Return);
            await sleep(100);
            if (await clipboardText() === 'stripes')
                found++;
            await copy(`other ${i}`);
        }
        check(found === 15, `fast typing finds the entry (${found} of 15)`);

        // Several at once, from the popup and from the shelf.
        const store = satchel._store;
        for (const text of ['second line', 'first line'])
            await store.add({text, formats: []});
        await press(SUPER, Clutter.KEY_x);
        await press(SHIFT, Clutter.KEY_Down);
        await press(Clutter.KEY_Return);
        await sleep(300);
        const recent = store.clips.filter(clip => !clip.pinned).slice(0, 2).map(({text}) => text);
        check(await clipboardText() === 'first line\nsecond line' &&
            recent.join() === 'first line,second line', 'two clips are pasted together');
        store.remove(...store.clips.filter(({text}) => recent.includes(text)).map(({id}) => id));
        satchel._shelf._callbacks.onPaste(['https://example.org/a', 'https://example.org/b'], false);
        await sleep(300);
        check(await clipboardText() === 'https://example.org/a\nhttps://example.org/b',
            'links from the shelf are pasted as text');
        satchel._shelf._callbacks.onPaste(['file:///tmp/a%20b', 'file:///tmp/c'], false);
        await sleep(300);
        const mimes = global.display.get_selection().get_mimetypes(Meta.SelectionType.SELECTION_CLIPBOARD);
        check(mimes[0] === 'text/uri-list' &&
            await clipboardText() === 'file:///tmp/a%20b\r\nfile:///tmp/c', 'and files as files');

        // Notes are the same on the shelf and in Satchel.
        const shelfList = `${GLib.get_user_data_dir()}/satchel/shelf.json`;
        const onShelf = () => GLib.file_test(shelfList, GLib.FileTest.EXISTS)
            ? new TextDecoder().decode(GLib.file_get_contents(shelfList)[1]) : '';
        satchel._shelf._callbacks.onNote('buy oat milk');
        await waitFor(() => onShelf().includes('satchel-note:'), 'the note on the shelf');
        const note = store.clips.find(({text}) => text === 'buy oat milk');
        check(note?.note && onShelf().includes(note.id), 'a dropped text is a quick note in Satchel');
        satchel._shelf._callbacks.onPaste([`satchel-note:${note.id}`, 'https://example.org/a'], false);
        await sleep(300);
        check(await clipboardText() === 'buy oat milk\nhttps://example.org/a', 'which can be pasted from there');
        satchel._shelf._callbacks.onOpenNote(note.id);
        await sleep(200);
        check(satchel._popup.isOpen && satchel._popup._list.item.clip.id === note.id,
            'opening it shows it in the popup');
        satchel._popup.close();
        store.remove(note.id);
        await waitFor(() => !onShelf().includes(note.id), 'the note to leave the shelf');
        check(true, 'deleting it in Satchel takes it off the shelf');
        const link = await store.add({text: 'https://example.org/clip', formats: []});
        const [, png] = GLib.file_get_contents(
            extension.dir.get_child('satchel.svg').get_path());
        const picture = await store.add({text: '', formats: [{mime: 'image/png', bytes: new GLib.Bytes(png)}]});
        await satchel._putOnShelf([link, picture]);
        await waitFor(() => onShelf().includes('example.org/clip') && onShelf().includes('/satchel/shelf/Image'),
            'the clips on the shelf');
        check(true, 'clips can be put on the shelf');
        store.remove(link.id, picture.id);

        // Paste stack.
        const [newest] = satchel._store.clips.filter(clip => !clip.pinned);
        await press(SUPER, Clutter.KEY_x);
        await press(Clutter.KEY_End);
        await press(CTRL, Clutter.KEY_space);
        check(satchel._stack.ids.length === 1, 'Ctrl+Space fills the paste stack');
        await press(Clutter.KEY_Escape);
        await press(SUPER, SHIFT, Clutter.KEY_v);
        await sleep(500);
        check(satchel._stack.ids.length === 0, 'Super+Shift+V pastes from the stack');
        await press(SUPER, SHIFT, Clutter.KEY_v);
        const messages = Main.messageTray.getSources().find(({title}) => title === 'Satchel');
        check(messages?.notifications.some(({title}) => title === 'The paste stack is empty') &&
            messages.icon.get_file().query_exists(null), 'a message comes under its name and logo');
        report('newest kind', newest.kind);

        // Private mode.
        const settings = satchel._settings;
        settings.set_boolean('private-mode', true);
        const count = satchel._store.clips.length;
        await copy('not recorded');
        check(satchel._store.clips.length === count, 'private mode records nothing');
        satchel._screenText.capture = () => Promise.resolve('read from the screen');
        await satchel._copyScreenText();
        check(satchel._store.clips.length === count &&
            await clipboardText() === 'read from the screen', 'nor text from the screen');
        delete satchel._screenText.capture;
        settings.set_boolean('private-mode', false);

        // A chosen action also follows the setting.
        settings.set_boolean('paste-directly', false);
        await satchel._applyAction('uppercase', {kind: 'text', text: 'only copied'});
        check(await clipboardText() === 'ONLY COPIED', 'an action copies its result');
        settings.set_boolean('paste-directly', true);

        // Ctrl with a letter, on a keyboard with other letters.
        const sources = new Gio.Settings({schema_id: 'org.gnome.desktop.input-sources'});
        sources.set_value('sources', new GLib.Variant('a(ss)', [['xkb', 'ru']]));
        await sleep(700);
        satchel._popup.open('clipboard', {x: 300, y: 200, width: 1, height: 18});
        await sleep(200);
        input.pressCodes(29, 37);
        await sleep(300);
        check(satchel._popup._mode === 'actions', 'Ctrl+K works on a Russian keyboard');
        satchel._popup.close();
        sources.set_value('sources', new GLib.Variant('a(ss)', [['xkb', 'us']]));
        await sleep(700);

        // Shortcuts can be changed and cleared.
        settings.set_strv('open-clipboard', ['<Super>b']);
        await sleep(200);
        await press(SUPER, Clutter.KEY_x);
        check(!satchel._popup.isOpen, 'the old shortcut stops working');
        await press(SUPER, Clutter.KEY_b);
        check(satchel._popup.isOpen, 'the new shortcut works');
        await press(Clutter.KEY_Escape);
        settings.set_strv('open-clipboard', []);
        await sleep(200);
        await press(SUPER, Clutter.KEY_b);
        check(!satchel._popup.isOpen, 'a cleared shortcut does nothing');
        settings.reset('open-clipboard');

        // Shelf and screen text.
        await press(SUPER, SHIFT, Clutter.KEY_d);
        await waitFor(() => satchel._shelf._window, 'shelf window');
        check(true, 'Super+Shift+D opens the shelf');
        await sleep(400);
        await press(SUPER, SHIFT, Clutter.KEY_d);
        check(!satchel._shelf._isOpen, 'and closes it');
        await press(SUPER, SHIFT, Clutter.KEY_x);
        check(global.stage.get_grab_actor() !== null, 'Super+Shift+X starts selecting an area');
        await press(Clutter.KEY_Escape);

        // Off and on.
        const index = Gio.File.new_for_path(
            GLib.build_filenamev([GLib.get_user_data_dir(), 'satchel', 'clips.json']));
        const saved = satchel._store.clips.map(clip => clip.id).join();
        const children = Main.uiGroup.get_n_children();
        for (let i = 0; i < 10; i++) {
            manager.disableExtension(UUID);
            await sleep(60);
            manager.enableExtension(UUID);
            await sleep(60);
        }
        await waitFor(() => extension.stateObj?._monitor, 'extension to start again');
        check(Main.uiGroup.get_n_children() === children, 'turning it off and on leaves no actors');
        check(extension.stateObj._store.clips.map(clip => clip.id).join() === saved,
            'clips survive turning it off and on');
        check(index.query_exists(null), 'clips are on disk');
        const mode = Shell.ActionMode.NORMAL;
        check(Main.actionMode === mode, 'no modal is left open');
        client.get_subprocess().force_exit();
        await sleep(200);
    });
}
