// SPDX-License-Identifier: GPL-3.0-or-later
//
// needs: extension
//
// Turning Satchel off in the middle of something, a locked screen and a damaged
// history. Also run with the files of a release, so it sets its own shortcuts.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {check, Input, runTest, sleep, waitFor} from './harness.js';

const UUID = 'satchel@a5cension-srt.github.io';
const {KEY_Super_L: SUPER, KEY_Shift_L: SHIFT, KEY_Control_L: CTRL} = Clutter;
const ANCHOR = {x: 300, y: 200, width: 1, height: 18};

const input = new Input();
const manager = Main.extensionManager;

async function copy(text) {
    St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
    await sleep(200);
}

async function press(...keys) {
    input.press(...keys);
    await sleep(200);
}

function start() {
    return waitFor(() => {
        const satchel = manager.lookup(UUID)?.stateObj;
        return satchel?._monitor && satchel;
    }, 'extension to start');
}

function getShelf() {
    return global.get_window_actors().find(actor => actor.meta_window.title === 'Satchel Shelf');
}

function hasText(satchel, text) {
    return satchel._store.clips.some(clip => clip.text === text);
}

export function run() {
    return runTest(async () => {
        let satchel = await start();
        check(!manager.lookup(UUID).error, 'no error on enable');
        satchel._settings.set_strv('open-clipboard', ['<Super>x']);
        satchel._settings.set_boolean('show-preview', true);
        for (const text of ['kept', 'a longer text, so that the preview has something to show. '.repeat(9)])
            await copy(text);
        check(hasText(satchel, 'kept'), 'a copy is recorded');
        await satchel._store.addQuill('address', 'Baker Street');

        // Off, in the middle of something.
        const openPopup = async () => {
            satchel._popup.open('clipboard', ANCHOR);
            await sleep(250);
        };
        const states = {
            'the popup is open': openPopup,
            'its actions are shown': async () => {
                await openPopup();
                await press(CTRL, Clutter.KEY_k);
            },
            'it shows a QR code': async () => {
                await openPopup();
                await press(CTRL, Clutter.KEY_q);
            },
            'it asks a question': async () => {
                await openPopup();
                await press(CTRL, SHIFT, Clutter.KEY_Delete);
            },
            'a clip was just removed': async () => {
                await openPopup();
                input.press(Clutter.KEY_Delete);
            },
            'it is just opening': () => satchel._popup.open('clipboard', ANCHOR),
            'an area of the screen is selected': async () => {
                satchel._copyScreenText();
                await waitFor(() => global.stage.get_grab_actor(), 'the selection of an area');
            },
            'the shelf is open': async () => {
                satchel._shelf.toggle();
                await waitFor(getShelf, 'the shelf');
                await sleep(400);
            },
            'the shelf is just opening': () => satchel._shelf.toggle(),
        };
        manager.disableExtension(UUID);
        await sleep(100);
        const children = Main.uiGroup.get_n_children();
        for (const [name, enter] of Object.entries(states)) {
            manager.enableExtension(UUID);
            satchel = await start();
            await enter();
            manager.disableExtension(UUID);
            await waitFor(() => !getShelf(), 'the shelf to go');
            await sleep(100);
            check(Main.uiGroup.get_n_children() === children && !global.stage.get_grab_actor() &&
                Main.modalCount === 0 && Main.actionMode === Shell.ActionMode.NORMAL,
                `turned off while ${name}, it leaves nothing behind`);
        }
        await press(SUPER, Clutter.KEY_x);
        check(Main.modalCount === 0, 'its shortcuts stop working');
        manager.enableExtension(UUID);
        satchel = await start();
        await waitFor(() => hasText(satchel, 'kept'), 'the history');

        // A locked screen turns extensions off that don't ask to stay.
        satchel._popup.open('clipboard', ANCHOR);
        await sleep(250);
        Main.sessionMode.pushMode('unlock-dialog');
        await waitFor(() => !manager.lookup(UUID).stateObj?._store, 'Satchel to stop');
        check(Main.modalCount === 0, 'locking the screen closes the popup');
        await copy('copied while locked');
        await press(SUPER, Clutter.KEY_x);
        check(Main.modalCount === 0, 'nothing opens on a locked screen');
        Main.sessionMode.popMode('unlock-dialog');
        satchel = await start();
        check(!hasText(satchel, 'copied while locked'), 'copies made while it was locked are not recorded');
        check(hasText(satchel, 'kept') && satchel._store.clips.some(({tag}) => tag === 'address'),
            'the history is back after unlocking');
        await copy('after unlocking');
        check(hasText(satchel, 'after unlocking'), 'and grows again');
        await press(SUPER, Clutter.KEY_x);
        check(satchel._popup.isOpen, 'the shortcut works again');
        await press(Clutter.KEY_Escape);

        // A damaged history.
        manager.disableExtension(UUID);
        await sleep(300);
        const folder = GLib.build_filenamev([GLib.get_user_data_dir(), 'satchel']);
        GLib.file_set_contents(`${folder}/clips.json`, '{"clips": [{"id"');
        manager.enableExtension(UUID);
        satchel = await start();
        const messages = Main.messageTray.getSources().find(({title}) => title === 'Satchel');
        check(messages?.notifications.some(({title}) => title === 'Your saved clips could not be read'),
            'a damaged history is reported');
        await copy('a new beginning');
        check(hasText(satchel, 'a new beginning'), 'and a new one is started');
    });
}
