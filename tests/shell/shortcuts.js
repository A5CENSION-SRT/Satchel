// SPDX-License-Identifier: GPL-3.0-or-later

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {check, Input, runTest, sleep, spawnClient, waitFor, waitForWindow} from './harness.js';
import {createExtensionDir} from './shelfUtils.js';

const {KEY_Super_L: SUPER} = Clutter;
const SCHEMA = 'org.example.shortcuts';

// Two shortcuts that are not set by default, like in the build for
// extensions.gnome.org.
function createSettings() {
    const dir = GLib.dir_make_tmp(null);
    GLib.file_set_contents(`${dir}/${SCHEMA}.gschema.xml`, `<schemalist>
        <schema id="${SCHEMA}" path="/org/example/shortcuts/">
            <key name="first" type="as"><default>[]</default></key>
            <key name="second" type="as"><default>[]</default></key>
            <key name="ibus-keys" type="as"><default>[]</default></key>
        </schema></schemalist>`);
    GLib.spawn_command_line_sync(`glib-compile-schemas ${dir}`);
    const source = Gio.SettingsSchemaSource.new_from_directory(dir, null, false);
    return new Gio.Settings({settings_schema: source.lookup(SCHEMA, false)});
}

export function run() {
    return runTest(async () => {
        const {Shortcuts} = await import(`file://${createExtensionDir()}/platform/shortcuts.js`);
        const settings = createSettings();
        const input = new Input();
        const press = async (...keys) => {
            // Mutter applies a changed setting a moment later.
            await sleep(100);
            input.press(...keys);
            await sleep(200);
        };

        const messages = [];
        Main.messageTray.getSources().forEach(source => source.destroy());
        const id = Main.messageTray.connect('source-added', (_tray, source) =>
            source.connect('notification-added', (_source, message) => messages.push(message)));
        const hits = [];
        let settingsOpened = 0;
        const create = () => new Shortcuts({
            settings,
            handlers: {first: () => hits.push('first'), second: () => hits.push('second')},
            openPrefs: () => settingsOpened++,
        });
        const takeHits = () => hits.splice(0).join();

        // Nothing set.
        let shortcuts = create();
        check(messages.length === 1, 'the user is told that no shortcuts are set');
        messages[0].actions[0].activate();
        check(settingsOpened === 1, 'with a button to the settings');
        shortcuts.destroy();
        shortcuts = create();
        check(messages.length === 1, 'and not again after the screen was locked');

        // Free keys.
        settings.set_strv('first', ['<Super>j']);
        await press(SUPER, Clutter.KEY_j);
        check(takeHits() === 'first', 'a shortcut works as soon as it is set');
        settings.set_strv('first', ['<Super>k']);
        await press(SUPER, Clutter.KEY_j);
        check(takeHits() === '', 'the old keys stop working when it is changed');
        await press(SUPER, Clutter.KEY_k);
        check(takeHits() === 'first', 'the new keys work');
        check(messages.length === 1, 'free keys give no message');

        // Taken keys.
        const quickSettings = Main.panel.statusArea.quickSettings.menu;
        settings.set_strv('second', ['<Super>s']);
        check(messages.length === 2 && messages[1].title.startsWith('Super+S'),
            'the user is told when the Shell has the keys');
        await press(SUPER, Clutter.KEY_s);
        check(takeHits() === '' && quickSettings.isOpen, 'and the Shell keeps them');
        quickSettings.close();
        settings.set_strv('second', ['<Super>k']);
        check(messages.length === 3, 'two shortcuts with the same keys are reported');
        settings.set_strv('second', ['<Super>s']);
        check(messages.length === 3, 'each conflict is reported once');
        settings.set_strv('second', ['<Super>s', '<Super>j']);
        await press(SUPER, Clutter.KEY_j);
        check(takeHits() === 'second', 'of two sets of keys the free one works');

        // Keys that IBus takes while a text field has the focus.
        const ibus = new Gio.Settings({schema_id: 'org.freedesktop.ibus.panel.emoji'});
        ibus.set_strv('hotkey', ['<Super>period', '<Super>semicolon']);
        const client = spawnClient('editor');
        const window = await waitForWindow('editor');
        window.activate(global.get_current_time());
        await waitFor(() => Main.inputMethod.currentFocus, 'text focus');
        await sleep(1000);
        const hotkeys = () => ibus.get_strv('hotkey').sort().join();
        settings.set_strv('second', ['<Super>period']);
        check(hotkeys() === '<Super>semicolon', 'only the keys in use are taken from IBus');
        check(messages.length === 4 && messages[3].title.startsWith('Super+.'), 'the user is told');
        await sleep(1000);
        await press(SUPER, Clutter.KEY_period);
        check(takeHits() === 'second', 'they work while a text field has the focus');

        settings.set_strv('second', ['<Super>semicolon']);
        check(hotkeys() === '<Super>period', 'IBus gets keys back that are not used any more');
        shortcuts.destroy();
        check(hotkeys() === '<Super>period,<Super>semicolon' && !ibus.get_user_value('hotkey'),
            'destroy() leaves the settings of IBus as they were');
        shortcuts = create();
        check(hotkeys() === '<Super>period', 'and they are taken again the next time');
        check(messages.length === 5, 'which is told only once');

        shortcuts.destroy();
        check(Main.messageTray.getSources().every(source => source.count === 0),
            'destroy() removes the messages');
        await press(SUPER, Clutter.KEY_k);
        check(takeHits() === '', 'and the shortcuts');
        settings.set_strv('first', ['<Super>j']);
        await press(SUPER, Clutter.KEY_j);
        check(takeHits() === '', 'and does not follow the settings any more');

        // Cleared on purpose.
        settings.set_strv('first', []);
        settings.set_strv('second', []);
        create().destroy();
        check(messages.length === 5, 'cleared shortcuts give no hint');

        Main.messageTray.disconnect(id);
        client.get_subprocess().force_exit();
    });
}
