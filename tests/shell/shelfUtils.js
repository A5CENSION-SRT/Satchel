// SPDX-License-Identifier: GPL-3.0-or-later
//
// Helpers for shelf.js and screenText.js.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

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
    for (const name of ['lib', 'platform', 'shelf'])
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
