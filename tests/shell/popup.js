// SPDX-License-Identifier: GPL-3.0-or-later
//
// Drives the popup and the top bar menu with real input events.
// Set SATCHEL_SHOTS to a directory to also save screenshots.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Input, check, report, runTest, sleep, waitFor} from './harness.js';

const source = Gio.File.new_for_path(GLib.getenv('SATCHEL_TEST_DIR'))
    .resolve_relative_path('../../src/extension');
const shots = GLib.getenv('SATCHEL_SHOTS');

// The modules are not loaded by the extension system here, so give their
// gettext functions something to work with.
Extension.lookupByURL = () => ({
    gettext: text => text,
    ngettext: (one, many, n) => n === 1 ? one : many,
});

const load = path => import(source.get_child(path).get_uri());

async function screenshot(name) {
    if (!shots)
        return;
    await sleep(250);
    const stream = Gio.File.new_for_path(`${shots}/${name}.png`)
        .replace(null, false, Gio.FileCreateFlags.NONE, null);
    await new Promise((resolve, reject) => {
        const shooter = new Shell.Screenshot();
        shooter.screenshot(false, stream, (_object, result) => {
            try {
                shooter.screenshot_finish(result);
                resolve();
            } catch (e) {
                reject(e);
            }
        });
    });
    stream.close(null);
}

// A screenshot of an icon, to have a recognisable picture to list.
async function makeImage() {
    const texture = new Gio.FileIcon({
        file: Gio.File.new_for_path('/usr/share/icons/hicolor/scalable/apps/org.gnome.Shell.Extensions.svg'),
    });
    const icon = new St.Icon({gicon: texture, icon_size: 256, x: 200, y: 300});
    Main.uiGroup.add_child(icon);
    await sleep(300);
    const stream = Gio.MemoryOutputStream.new_resizable();
    const shooter = new Shell.Screenshot();
    await new Promise(resolve => {
        shooter.screenshot_area(100, 300, 456, 256, stream, (_object, result) => {
            shooter.screenshot_area_finish(result);
            resolve();
        });
    });
    icon.destroy();
    stream.close(null);
    return stream.steal_as_bytes();
}

// Compiles the schema with no shortcuts into the private data directory.
async function loadSettings() {
    const id = 'org.gnome.shell.extensions.satchel';
    const template = source.resolve_relative_path(`../../data/schemas/${id}.gschema.xml.in`);
    const [, xml] = template.load_contents(null);
    const dir = GLib.build_filenamev([GLib.get_user_data_dir(), 'schemas']);
    GLib.mkdir_with_parents(dir, 0o700);
    GLib.file_set_contents(`${dir}/${id}.gschema.xml`, new TextDecoder().decode(xml)
        .replaceAll('@schema_id@', id).replace(/@\w+@/g, '[]'));
    await Gio.Subprocess.new(['glib-compile-schemas', dir], Gio.SubprocessFlags.NONE).wait_check_async(null);
    const schemas = Gio.SettingsSchemaSource.new_from_directory(
        dir, Gio.SettingsSchemaSource.get_default(), false);
    return new Gio.Settings({settings_schema: schemas.lookup(id, false)});
}

async function fillStore(store) {
    const encode = text => [{
        mime: 'text/plain;charset=utf-8',
        bytes: new GLib.Bytes(new TextEncoder().encode(text)),
    }];
    const add = text => store.add({text, formats: encode(text)});

    for (let i = 1; i <= 92; i++)
        await add(`Older note number ${i}`);
    await add('{"name": "satchel", "version": 1, "tags": ["clipboard", "emoji"]}');
    await add('def greet(name):\n    return f"Hello, {name}"\n');
    await store.add({text: '', formats: [{mime: 'image/png', bytes: await makeImage()}]});
    await add('#e66100');
    await add('https://extensions.gnome.org/about/');
    await store.add({
        text: '/home/user/Documents/Budget 2026.ods\n/home/user/Documents/Notes.md',
        formats: [{
            mime: 'text/uri-list',
            bytes: new GLib.Bytes(new TextEncoder().encode(
                'file:///home/user/Documents/Budget%202026.ods\r\nfile:///home/user/Documents/Notes.md\r\n')),
        }],
    });
    await add('Meet at the north entrance at 10:30');
    await store.addQuill('address', '221B Baker Street, London NW1 6XE');
    await store.addQuill('email', 'someone@example.com');
}

export function run() {
    return runTest(async () => {
        const {Store} = await load('lib/store.js');
        const {EmojiIndex} = await load('lib/emoji.js');
        const {PasteStack} = await load('lib/pasteStack.js');
        const {Popup} = await load('ui/popup.js');
        const {Indicator} = await load('ui/indicator.js');

        // run.sh turns animations off, but scrolling should be tested with them.
        new Gio.Settings({schema_id: 'org.gnome.desktop.interface'})
            .set_boolean('enable-animations', true);

        const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
        theme.load_stylesheet(source.get_child('stylesheet.css'));

        const store = new Store({dir: `${GLib.get_user_data_dir()}/satchel`, historyLimit: 100});
        await store.load();
        await fillStore(store);
        const emojiIndex = new EmojiIndex();
        emojiIndex.recent = [];
        await emojiIndex.load(source.get_child('emoji.json'));

        const settings = await loadSettings();
        const calls = [];
        const options = {
            store,
            emojiIndex,
            settings,
            onPaste: request => calls.push({modal: Main.modalCount, ...request}),
            onAction: (id, clip) => calls.push({id, clip}),
            onStack: clip => calls.push({stack: clip.id}),
            openPrefs: () => calls.push({prefs: true}),
        };
        let popup = new Popup(options);
        const input = new Input();
        input.move(5, 700);
        const anchor = {x: 300, y: 120, width: 2, height: 18};
        const modalCount = Main.modalCount;
        const text = () => popup._text.text;
        const selected = () => popup._list.item;

        const press = async (...keys) => {
            input.press(...keys.map(key => Clutter[`KEY_${key}`]));
            await sleep(60);
        };
        const click = async (actor, button = Clutter.BUTTON_PRIMARY) => {
            const [x, y] = actor.get_transformed_position();
            input.move(x + actor.width / 2, y + actor.height / 2);
            await sleep(60);
            for (const state of [Clutter.ButtonState.PRESSED, Clutter.ButtonState.RELEASED])
                input._pointer.notify_button(GLib.get_monotonic_time(), button, state);
            await sleep(80);
        };
        const openTimed = async first => {
            const start = GLib.get_monotonic_time();
            popup.open(first, anchor);
            const opened = GLib.get_monotonic_time();
            await new Promise(resolve => {
                const id = global.stage.connect('after-paint', () => {
                    global.stage.disconnect(id);
                    resolve();
                });
            });
            const painted = GLib.get_monotonic_time();
            report(`time ${first}: open ${(opened - start) / 1000} ms, painted ${(painted - start) / 1000} ms`);
            return (painted - start) / 1000;
        };

        // Opening
        // The first time also loads fonts, icons and styles.
        const seen = new Set();
        for (const first of ['clipboard', 'quill', 'clipboard', 'quill', 'clipboard']) {
            const time = await openTimed(first);
            if (seen.has(first))
                check(time < 50, `${first} painted within 50 ms`);
            seen.add(first);
            await sleep(150);
            popup.close();
            await sleep(50);
        }
        await openTimed('clipboard');
        await sleep(100);
        check(popup.isOpen && Main.modalCount === modalCount + 1, 'open holds one grab');
        check(popup.actor.width <= 390 && popup.actor.height <= 425,
            `size ${popup.actor.width}x${popup.actor.height}`);
        check(popup.actor.y === anchor.y + anchor.height + 6, 'placed under the anchor');
        check(popup._list.items.some(({clip}) => clip?.kind === 'image'), 'image listed');
        const imageRow = popup._list._cells[popup._list.items.findIndex(({clip}) => clip?.kind === 'image')];
        check(imageRow.height >= 60, 'rows keep their full height');
        await screenshot('clipboard');

        // List navigation
        const firstClip = selected().clip;
        await press('Down');
        check(popup._list.selected === 1, 'Down selects the next row');
        await press('Up');
        for (let i = 0; i < 30; i++)
            input.press(Clutter.KEY_Down);
        await sleep(400);
        check(popup._list.selected === 30, 'scrolls past the first batch');
        const [, cellY] = popup._list._cells[30].get_transformed_position();
        const [, scrollY] = popup._list.actor.get_transformed_position();
        check(cellY >= scrollY - 1 &&
            cellY + popup._list._cells[30].height <= scrollY + popup._list.actor.height + 1, 'selection visible');

        // Search in everything, then in one tab
        await input.type('email');
        await sleep(60);
        check(selected().type === 'quill' && selected().clip.tag === 'email', 'exact Quill name first');
        check(popup._scope === 'all', 'opening does not lock a tab');
        await press('Escape');
        check(popup.isOpen && text() === '', 'Esc clears the query first');
        await input.type('note');
        await sleep(60);
        await screenshot('search');
        check(new Set(popup._list.items.map(({type}) => type)).size > 1, 'searches several tabs');
        await press('Tab');
        check(popup._scope === 'quill', 'Tab limits the search');
        await press('Shift_L', 'Tab');
        check(popup._scope === 'clipboard' &&
            popup._list.items.every(({type}) => type === 'clip'), 'Shift+Tab goes back');
        await screenshot('search-clipboard-tab');
        await press('Escape');
        await press('Escape');
        check(popup.isOpen && popup._scope === 'all', 'Esc unlocks the tab');
        await press('Escape');
        check(!popup.isOpen && Main.modalCount === modalCount, 'Esc closes and releases the grab');

        // Emoji grid
        popup.open('quill', anchor);
        await sleep(100);
        await screenshot('quill-and-emoji');
        await click(popup._tabBar._buttons.get('emoji'));
        check(popup._scope === 'emoji', 'clicking a tab limits the search');
        await press('Right');
        await press('Down');
        check(popup._list.selected === 10, 'arrows move in the emoji grid');
        await screenshot('emoji');
        await click(popup._tabBar._groupButtons.get(3));
        check(popup._list.items.length > 0, 'emoji group listed');
        await input.type('heart');
        await sleep(60);
        await press('Left');
        check(popup._list.selected === 0 && popup._text.cursor_position === 4, 'Left edits the query');
        await press('Right');
        check(popup._list.selected === 0, 'Right edits the query');
        await press('Right');
        check(popup._list.selected === 1, 'Right at the end of the query moves in the grid');
        await screenshot('emoji-search');
        await press('Return');
        check(calls.at(-1)?.emoji && !calls.at(-1).plain && calls.at(-1).modal === modalCount,
            'Enter pastes the emoji after closing');

        // Clip keys
        popup.open('clipboard', anchor);
        await sleep(80);
        await press('Shift_L', 'Return');
        check(calls.at(-1).plain && calls.at(-1).clip.id === firstClip.id, 'Shift+Enter pastes plain');
        popup.open('clipboard', anchor);
        await sleep(80);
        await press('Control_L', 'c');
        check(calls.at(-1).copyOnly && !popup.isOpen, 'Ctrl+C copies only');

        popup.open('clipboard', anchor);
        await input.type('north');
        await sleep(60);
        const id = selected().clip.id;
        await press('Control_L', 'space');
        check(calls.at(-1).stack === id && popup.isOpen, 'Ctrl+Space adds to the stack');
        await press('Control_L', 'p');
        check(store.get(id).pinned && selected().clip.id === id, 'Ctrl+P pins and keeps the selection');
        await press('Control_L', 't');
        await input.type('meeting');
        await sleep(60);
        await screenshot('tag');
        await press('Return');
        check(store.get(id).tag === 'meeting' && text() === 'north', 'Ctrl+T sets the tag');
        await press('Escape');

        await press('Control_L', 'k');
        check(popup._mode === 'actions' && popup._list.items.length >= 6, 'Ctrl+K lists actions');
        await press('Escape');
        check(popup._mode === 'search' && popup.isOpen, 'Esc leaves the actions');

        // Reorder and remove, among the unpinned clips
        const unpinned = () => store.clips.filter(clip => !clip.pinned).map(clip => clip.id);
        const [a, b] = unpinned();
        popup._list.select(popup._list.items.findIndex(({clip}) => clip?.id === a));
        await press('Alt_L', 'Down');
        check(unpinned()[0] === b && unpinned()[1] === a && selected().clip.id === a, 'Alt+Down moves down');
        await press('Alt_L', 'Up');
        check(unpinned()[0] === a, 'Alt+Up moves up');
        const count = store.clips.length;
        await press('Delete');
        check(store.clips.length === count - 1 && !store.get(a) && popup.isOpen, 'Delete removes');

        // Smart actions
        const link = popup._list.items.findIndex(({clip}) => clip?.kind === 'link');
        popup._list.select(link);
        await sleep(60);
        await click(popup._list._cells[link], Clutter.BUTTON_SECONDARY);
        check(popup._mode === 'actions', 'secondary click opens the actions');
        await screenshot('actions');
        await click(popup._list._cells[0]);
        check(calls.at(-1).id && !popup.isOpen, 'smart action runs after closing');

        // Pointer
        popup.open('clipboard', anchor);
        await sleep(80);
        await click(popup._list._cells[2]);
        check(calls.at(-1).clip && !calls.at(-1).plain && !popup.isOpen, 'click pastes');
        popup.open('clipboard', anchor);
        await sleep(80);
        input.move(1100, 600);
        input.button(true);
        input.button(false);
        await sleep(80);
        check(!popup.isOpen && Main.modalCount === modalCount, 'click outside closes');

        // Placement
        const low = {x: 1270, y: 690, width: 2, height: 18};
        popup.open('clipboard', low);
        await sleep(60);
        check(popup.actor.y + popup.actor.height <= low.y &&
            popup.actor.x + popup.actor.width <= 1280, 'flips above, inside the screen');
        popup.close();

        // Empty Quill tab
        popup.open('quill', anchor);
        await input.type('zzzzqq');
        await sleep(60);
        await screenshot('no-results');
        popup.close();

        // Quill entries: new, edit, cancel
        popup.open('quill', anchor);
        await input.type('wifi');
        await sleep(60);
        check(popup._list.items.at(-1).action?.label === 'New Quill entry', 'offers a new entry');
        await press('Control_L', 'n');
        check(popup._mode === 'form' && text() === 'wifi', 'Ctrl+N opens the form with the name');
        await press('Return');
        check(popup._mode === 'form' && popup._value.text.has_key_focus(), 'Enter asks for the value');
        await input.type('first');
        await press('Shift_L', 'Return');
        await input.type('second');
        await sleep(60);
        await screenshot('new-entry');
        await press('Return');
        await waitFor(() => popup._mode === 'search', 'entry to be saved');
        const wifi = store.clips.find(clip => clip.tag === 'wifi');
        check(wifi?.text === 'first\nsecond' && selected().clip.id === wifi.id, 'entry saved and selected');
        await press('Control_L', 'e');
        await press('Tab');
        await press('End');
        await input.type('!');
        await press('Tab');
        await press('End');
        await input.type('2');
        await click(popup._saveButton);
        check(wifi.tag === 'wifi2' && wifi.text.length === 'first\nsecond!'.length, 'Ctrl+E edits name and value');
        await press('Control_L', 'n');
        popup._value.text.text = 'line\n'.repeat(60);
        popup._value.focus();
        popup._value.text.set_cursor_position(-1);
        await press('End');
        await press('Up');
        const {vadjustment} = popup._value.actor;
        check(vadjustment.value > 0 && vadjustment.value + vadjustment.page_size <= vadjustment.upper + 1,
            'the value scrolls to the cursor');
        await press('Escape');
        check(popup._mode === 'search' && popup.isOpen, 'Esc cancels the form');
        popup.close();
        popup.open('quill', anchor);
        await sleep(80);
        await click(popup._tabBar._buttons.get('quill'));
        await screenshot('quill');
        await click(popup._list._cells.at(-1));
        check(popup._mode === 'form', 'click on the last row opens the form');
        popup.close();

        // The same actions with the mouse
        popup.open('clipboard', anchor);
        await sleep(80);
        const pinned = store.clips.filter(clip => clip.pinned);
        await click(popup._actionsButton);
        await input.type('move down');
        await sleep(60);
        await click(popup._list._cells[0]);
        check(store.clips[1].id === pinned[0].id && popup.isOpen, 'moves down from the actions menu');
        popup.close();

        // An image has no plain text, and a long clip must not stall the Shell
        popup.open('clipboard', anchor);
        await sleep(80);
        popup._list.select(popup._list.items.findIndex(({clip}) => clip?.kind === 'image'));
        await press('Shift_L', 'Return');
        check(calls.at(-1).clip.kind === 'image' && !calls.at(-1).plain, 'images are never pasted as plain text');
        const long = await store.add({text: 'lorem ipsum '.repeat(400000), formats: []});
        const longTime = await openTimed('clipboard');
        check(longTime < 50, 'a 5 MB clip does not slow down opening');
        popup._list.select(popup._list.items.findIndex(({clip}) => clip?.id === long.id));
        const before = GLib.get_monotonic_time();
        popup._openActions();
        const took = (GLib.get_monotonic_time() - before) / 1000;
        report(`actions for a 5 MB clip: ${took} ms`);
        check(took < 50 && popup._mode === 'actions', 'nor its actions');
        popup.close();
        store.remove(long.id);

        // Settings apply while the popup is open
        popup.open('clipboard', anchor);
        await sleep(80);
        settings.set_strv('tabs', ['emoji', 'clipboard']);
        settings.set_int('popup-width', 320);
        settings.set_int('popup-height', 300);
        settings.set_string('popup-density', 'compact');
        settings.set_string('popup-style', 'light');
        settings.set_boolean('show-key-hints', false);
        await sleep(100);
        check(popup.actor.width === 320 && popup.actor.height === 300, 'size follows the settings');
        check(popup._tabBar.scopes.join() === 'emoji,clipboard' && popup._opened === 'clipboard', 'tabs follow the settings');
        await screenshot('settings-light');
        await input.type('wifi');
        await sleep(60);
        check(popup._list.items.length > 0 &&
            popup._list.items.every(({type}) => type !== 'quill' && type !== 'action'), 'a hidden tab is not searched');
        popup.close();
        settings.set_strv('tabs', ['quill']);
        popup.open('clipboard', anchor);
        await sleep(60);
        check(popup._opened === 'quill' && popup._list.items.every(({type}) => type !== 'emoji'), 'only Quill');
        popup.close();
        settings.set_strv('tabs', []);
        check(popup._tabBar.scopes.length === 3, 'some tab always stays on');
        settings.set_string('popup-position', 'center');
        settings.set_int('popup-height', 720);
        settings.set_int('popup-width', 640);
        popup.open('quill', anchor);
        await sleep(60);
        const area = Main.layoutManager.getWorkAreaForMonitor(0);
        check(popup.actor.height === area.height && popup.actor.x === 320, 'fits the screen, centred');
        await screenshot('settings-large');
        settings.set_string('popup-position', 'pointer');
        input.move(900, 100);
        await sleep(50);
        popup.close();
        settings.set_int('popup-height', 420);
        popup.open('quill', anchor);
        check(popup.actor.x === Math.min(900, 640), 'opens at the pointer');
        popup.close();
        for (const key of settings.settings_schema.list_keys())
            settings.reset(key);

        // Settings are reachable without the top bar icon
        popup.open('clipboard', anchor);
        await sleep(60);
        await press('Control_L', 'comma');
        check(calls.at(-1).prefs && !popup.isOpen, 'Ctrl+, opens the settings');

        // Other styles
        const themes = 'resource:///org/gnome/shell/theme';
        for (const [name, uri] of [
            ['yaru', 'file:///usr/share/gnome-shell/theme/Yaru/gnome-shell.css'],
            ['yaru-dark', 'file:///usr/share/gnome-shell/theme/Yaru-dark/gnome-shell.css'],
            ['light', `${themes}/gnome-shell-light.css`],
            ['high-contrast', `${themes}/gnome-shell-high-contrast.css`],
        ]) {
            const file = Gio.File.new_for_uri(uri);
            if (!shots || !file.query_exists(null))
                continue;
            const context = St.ThemeContext.get_for_stage(global.stage);
            const old = context.get_theme();
            const other = new St.Theme({default_stylesheet: file});
            other.load_stylesheet(source.get_child('stylesheet.css'));
            context.set_theme(other);
            popup.open('clipboard', anchor);
            await press('Tab');
            await press('Shift_L', 'Tab');
            await screenshot(`style-${name}`);
            popup.close();
            context.set_theme(old);
        }

        // Doubled size, as on a HiDPI screen
        const context = St.ThemeContext.get_for_stage(global.stage);
        settings.set_int('popup-height', 320);
        context.scale_factor = 2;
        popup.open('clipboard', anchor);
        await sleep(100);
        check(popup.actor.width === 760 && popup.actor.height === 640, 'scales with the screen');
        popup._list.select(popup._list.items.findIndex(({clip}) => clip?.kind === 'image'));
        await screenshot('scale-2');
        popup.close();
        context.scale_factor = 1;
        settings.reset('popup-height');

        // Destroying at a bad time
        // The images are still loading after the first frame.
        await openTimed('clipboard');
        popup.destroy();
        popup.destroy();
        await sleep(100);
        check(Main.modalCount === modalCount, 'destroy while open releases the grab');
        await store.addQuill('late', 'change after destroy');
        popup = new Popup(options);
        popup.open('quill', anchor);
        await sleep(200);
        popup.destroy();
        await sleep(100);

        // Top bar menu
        const stack = new PasteStack();
        const indicator = new Indicator({
            settings,
            stack,
            onOpen: () => calls.push({opened: Main.modalCount}),
            onCopyScreenText: () => {},
            onToggleShelf: () => {},
            openPrefs: () => {},
        });
        Main.panel.addToStatusArea('satchel-test', indicator);
        await sleep(100);
        stack.push('1');
        stack.push('2');
        indicator.menu.open();
        await sleep(100);
        await screenshot('menu');
        check(indicator._countLabel.visible && indicator._countLabel.text === '2', 'stack count shown');
        await click(indicator._collectItem);
        check(stack.collecting, 'collect switch works');
        settings.set_boolean('show-indicator', false);
        check(!indicator.visible, 'top bar icon can be hidden');
        settings.set_boolean('show-indicator', true);
        await sleep(50);
        settings.set_boolean('private-mode', true);
        await waitFor(() => indicator._icon.icon_name === 'view-conceal-symbolic', 'private mode icon');
        indicator.menu.open();
        await sleep(100);
        await click(indicator.menu.firstMenuItem);
        check(calls.at(-1).opened === modalCount, 'menu grab is released before the popup opens');
        indicator.destroy();
        stack.push('3');

        store.destroy();
        theme.unload_stylesheet(source.get_child('stylesheet.css'));
    });
}
