// SPDX-License-Identifier: GPL-3.0-or-later
//
// Helpers for shelf.js, shelfKeyboard.js and screenText.js.

import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Input, sleep, waitFor, waitForWindow} from './harness.js';

const testDir = GLib.getenv('SATCHEL_TEST_DIR');
const UUID = 'satchel-parts@test';

// Links the source folders into an extension that is registered but not
// enabled. Shell gettext only works for modules inside an extension folder.
export function createExtensionDir() {
    const path = GLib.build_filenamev([GLib.get_user_data_dir(), 'gnome-shell', 'extensions', UUID]);
    GLib.mkdir_with_parents(path, 0o700);
    GLib.file_set_contents(`${path}/metadata.json`, JSON.stringify({
        uuid: UUID, name: 'Parts', description: 'Test', 'shell-version': ['50'],
    }));
    const source = GLib.canonicalize_filename('../../src/extension', testDir);
    for (const name of ['lib', 'platform', 'shelf', 'satchel.svg'])
        Gio.File.new_for_path(`${path}/${name}`).make_symbolic_link(`${source}/${name}`, null);

    const dir = Gio.File.new_for_path(path);
    const extension = Main.extensionManager.createExtensionObject(UUID, dir, 2);
    extension.stateObj = new Extension({...extension.metadata, dir, path});
    return path;
}

export function spawnShelfClient(...args) {
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
    launcher.setenv('GDK_BACKEND', 'wayland', true);
    return Meta.WaylandClient.new_subprocess(global.context, launcher,
        ['python3', GLib.build_filenamev([testDir, 'shelf_client.py']), ...args]);
}

// Files to put on the shelf, a window to drag them from, one to drop them on,
// and what both shelf tests do with them.
export async function createShelfScene() {
    const home = GLib.get_home_dir();
    const uri = name => Gio.File.new_for_path(`${home}/${name}`).get_uri();
    GLib.mkdir(`${home}/Holiday photos`, 0o700);
    GLib.file_set_contents(`${home}/Quarterly report 2026 final.txt`, 'report');
    GLib.file_set_contents(`${home}/übung #1 50%.txt`, 'names');
    const picture = `${home}/original.png`;
    const pixbuf = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 600, 400);
    pixbuf.fill(0x4a90d9ff);
    pixbuf.savev(picture, 'png', [], []);
    Gio.File.new_for_path(picture).copy(
        Gio.File.new_for_path(`${home}/beach.png`), 0, null, null);

    const sources = [
        uri('Quarterly report 2026 final.txt'),
        [uri('Holiday photos'), uri('übung #1 50%.txt'), uri('beach.png')].join(','),
        `image:${picture}`,
        'text:https://example.org/a?b=c%2Fd&e=f#part',
        'text:just some words',
        'uri-list:https://example.org/x%2Fy?q=%C3%BC#z',
    ];
    spawnShelfClient('source', ...sources);
    const source = await waitForWindow('source');
    spawnShelfClient('target');
    const target = await waitForWindow('target');
    for (const [window, x] of [[source, 20], [target, 660]]) {
        await waitFor(() => {
            window.move_frame(true, x, 420);
            return window.get_frame_rect().width === 600 && window.get_frame_rect().x === x;
        }, 'the test window to be in place');
    }
    await sleep(500);
    // The Shell's message that it can't lock the screen covers the tray.
    Main.messageTray.getSources().forEach(message => message.destroy());

    const input = new Input();
    const moveTo = async (x, y) => {
        const [fromX, fromY] = global.get_pointer();
        for (let i = 1; i <= 10; i++) {
            input.move(fromX + (x - fromX) * i / 10, fromY + (y - fromY) * i / 10);
            await sleep(16);
        }
    };
    // Starts dragging the source with that number.
    const drag = async number => {
        const rect = source.get_frame_rect();
        input.move(rect.x + rect.width * (number + 0.5) / sources.length, rect.y + rect.height / 2);
        await sleep(60);
        input.button(true);
        await sleep(60);
        const [x, y] = global.get_pointer();
        await moveTo(x + 30, y - 40);
    };
    const press = async (...keys) => {
        input.press(...keys.map(key => Clutter[`KEY_${key}`]));
        await sleep(120);
    };

    const tray = () => global.get_window_actors()
        .find(actor => actor.meta_window.title === 'Satchel Shelf');
    const trayShown = () => {
        const actor = tray();
        return actor?.opacity === 255 && actor.scale_y === 1 && actor;
    };
    // The saved list of the shelf.
    const listPath = `${GLib.get_user_data_dir()}/satchel/shelf.json`;
    const readList = () => JSON.parse(new TextDecoder().decode(
        GLib.file_get_contents(listPath)[1])).uris;
    const count = () => GLib.file_test(listPath, GLib.FileTest.EXISTS) ? readList().length : 0;
    const writeList = uris => {
        GLib.mkdir_with_parents(GLib.path_get_dirname(listPath), 0o700);
        GLib.file_set_contents(listPath, JSON.stringify({uris}));
    };

    return {
        home, uri, picture, source, target, input, moveTo, drag, press,
        tray, trayShown, count, readList, writeList,
    };
}

// How far the drawing in an area is from the area's left and right edge. The
// colour of the first pixel counts as empty.
export async function getMargins(x, y, width, height) {
    const output = Gio.MemoryOutputStream.new_resizable();
    await new Shell.Screenshot().screenshot_area(x, y, width, height, output);
    output.close(null);
    const image = GdkPixbuf.Pixbuf.new_from_stream(
        Gio.MemoryInputStream.new_from_bytes(output.steal_as_bytes()), null);
    const pixels = image.get_pixels();
    const isDrawn = column => {
        for (let row = 0; row < image.height; row++) {
            const at = row * image.rowstride + column * image.n_channels;
            if ([0, 1, 2].some(i => Math.abs(pixels[at + i] - pixels[i]) > 8))
                return true;
        }
        return false;
    };
    const columns = Array.from({length: image.width}, (_, column) => column).filter(isDrawn);
    const scale = image.width / width;
    return [columns[0] / scale, (image.width - 1 - columns.at(-1)) / scale];
}

// Saves the screen when SATCHEL_SHOTS names a directory.
export async function screenshot(name) {
    const dir = GLib.getenv('SATCHEL_SHOTS');
    if (!dir)
        return;
    const stream = Gio.File.new_for_path(`${dir}/shelf-${name}.png`)
        .replace(null, false, Gio.FileCreateFlags.NONE, null);
    await new Shell.Screenshot().screenshot_area(0, 0, 1280, 720, stream);
    stream.close(null);
}

// Settings for a ShelfController that a test can change.
export function createSettings(changes = {}) {
    const values = {
        'shelf-on-drag': true, 'shelf-on-hover': true, 'shelf-blur': true,
        'shelf-open-delay': 150, 'shelf-close-delay': 250, ...changes,
    };
    return {values, get_boolean: key => values[key], get_int: key => values[key]};
}
