// SPDX-License-Identifier: GPL-3.0-or-later
//
// needs: extension
// monitors: 2560x1440
//
// The popup and the shelf on a screen with a scale of 200% and of 125%.

import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {check, Input, runTest, sleep, waitFor} from './harness.js';

Gio._promisify(Gio.DBusConnection.prototype, 'call');

const MUTTER = ['org.gnome.Mutter.DisplayConfig', '/org/gnome/Mutter/DisplayConfig',
    'org.gnome.Mutter.DisplayConfig'];
const TEMPORARY = 1;
const input = new Input();

function callMutter(method, parameters) {
    return Gio.DBus.session.call(...MUTTER, method, parameters, null,
        Gio.DBusCallFlags.NONE, -1, null);
}

async function setScale(wanted) {
    const [serial, [[[connector], modes]]] =
        (await callMutter('GetCurrentState', null)).recursiveUnpack();
    const [mode, , , , , scales] = modes.find(([, width]) => width === 2560);
    // Mutter rounds a scale so that the screen has whole pixels.
    const scale = scales.find(value => Math.abs(value - wanted) < 0.05);
    await callMutter('ApplyMonitorsConfig', new GLib.Variant('(uua(iiduba(ssa{sv}))a{sv})',
        [serial, TEMPORARY, [[0, 0, scale, 0, true, [[connector, mode, {}]]]], {}]));
    await waitFor(() => Math.abs(global.display.get_monitor_scale(0) - scale) < 0.01, 'the scale');
    await sleep(1000);
}

function getBox(actor) {
    const [x, y] = actor.get_transformed_position();
    const [width, height] = actor.get_transformed_size();
    return {left: x, top: y, right: x + width, bottom: y + height};
}

function isInside(inner, outer) {
    const [a, b] = [inner, outer].map(getBox);
    return a.left >= b.left && a.top >= b.top && a.right <= b.right && a.bottom <= b.bottom;
}

function getShelf() {
    const actor = global.get_window_actors()
        .find(({meta_window: window}) => window.title === 'Satchel Shelf');
    return actor?.opacity === 255 && actor.scale_y === 1 ? actor.meta_window : null;
}

async function testPopup(satchel, name) {
    const popup = satchel._popup;
    const {panel} = popup._frame;
    popup.open('clipboard', {x: 230, y: 120, width: 1, height: 18});
    await sleep(400);
    const {width} = Main.layoutManager.primaryMonitor;
    check(isInside(popup._footer.actor, panel) && getBox(panel).right < width, `${name}: the popup is whole`);
    input.press(Clutter.KEY_Control_L, Clutter.KEY_Shift_L, Clutter.KEY_Delete);
    await sleep(500);
    check(popup._mode === 'confirm' && isInside(popup._confirmView._confirm, panel),
        `${name}: so is a question`);
    popup.close();
    await sleep(300);
}

async function testShelf(satchel, name, {text, picture}) {
    const shelf = satchel._shelf;
    const {width} = Main.layoutManager.primaryMonitor;
    const show = async uris => {
        shelf.put({uris});
        await sleep(500);
        shelf.show();
        const first = (await waitFor(getShelf, 'the shelf')).get_frame_rect();
        await sleep(600);
        const {x, y, width: w, height} = getShelf().get_frame_rect();
        return {first, x, y, width: w, height};
    };
    const small = await show([text]);
    check(small.first.height === small.height,
        `${name}: it opens at its full height (${small.first.height} of ${small.height})`);
    shelf.hide();
    await waitFor(() => !getShelf(), 'the shelf to close');
    check(Math.abs(small.x * 2 + small.width - width) <= 2 && small.y === Main.panel.height,
        `${name}: the shelf is below the middle of the bar`);
    const large = await show([picture]);
    check(large.height === small.height,
        `${name}: a picture is as high as other items (${large.height} and ${small.height})`);
    shelf.hide();
    await waitFor(() => !getShelf(), 'the shelf to close');
}

export function run() {
    return runTest(async () => {
        const satchel = await waitFor(() => {
            const {stateObj} = Main.extensionManager.lookup('satchel@a5cension-srt.github.io') ?? {};
            return stateObj?._monitor && stateObj;
        }, 'extension to start');
        for (const text of ['one', 'two', 'three'])
            await satchel._store.add({text, formats: []});

        for (const scale of [2, 1.25]) {
            const name = `${scale * 100}%`;
            await setScale(scale);
            await testPopup(satchel, name);

            const files = {
                text: `${GLib.get_home_dir()}/${scale}.txt`,
                picture: `${GLib.get_home_dir()}/${scale}.png`,
            };
            GLib.file_set_contents(files.text, 'text');
            const pixbuf = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 600, 600);
            pixbuf.fill(0x4a90d9ff);
            pixbuf.savev(files.picture, 'png', [], []);
            for (const kind of Object.keys(files))
                files[kind] = Gio.File.new_for_path(files[kind]).get_uri();
            await testShelf(satchel, name, files);
        }
    });
}
