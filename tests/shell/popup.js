// SPDX-License-Identifier: GPL-3.0-or-later
//
// Drives the popup and the top bar menu with real input events.
// Set SATCHEL_SHOTS to a directory to also save screenshots.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GnomeQR from 'gi://GnomeQR';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    Input, check, isQuick, report, runTest, sleep, spawnClient, waitFor, waitForWindow,
} from './harness.js';

const source = Gio.File.new_for_path(GLib.getenv('SATCHEL_TEST_DIR'))
    .resolve_relative_path('../../src/extension');
const shots = GLib.getenv('SATCHEL_SHOTS');

// The modules are not loaded by the extension system here, so give their
// gettext functions something to work with.
Extension.lookupByURL = () => ({
    gettext: text => text,
    ngettext: (one, many, n) => n === 1 ? one : many,
});

Gio._promisify(GnomeQR, 'generate_qr_code_async');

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

// Everything the tests of one area need.
async function setUp() {
    const [
        {Store}, {EmojiIndex}, {PasteStack}, {Popup}, {Indicator}, {ClipboardMonitor}, {Paster},
    ] = await Promise.all([
        'lib/store.js', 'lib/emoji.js', 'lib/pasteStack.js', 'ui/popup.js', 'ui/indicator.js',
        'platform/clipboardMonitor.js', 'platform/paster.js',
    ].map(load));

    // The harness turns animations off, but they are part of what is tested.
    new Gio.Settings({schema_id: 'org.gnome.desktop.interface'})
        .set_boolean('enable-animations', true);
    St.ThemeContext.get_for_stage(global.stage).get_theme()
        .load_stylesheet(source.get_child('stylesheet.css'));

    const store = new Store({dir: `${GLib.get_user_data_dir()}/satchel`, historyLimit: 100});
    await store.load();
    await fillStore(store);
    const emojiIndex = new EmojiIndex();
    emojiIndex.usage = {};
    await emojiIndex.load(source.get_child('emoji.json'));
    const settings = await loadSettings();

    const calls = [];
    const options = {
        store,
        emojiIndex,
        settings,
        onPaste: request => calls.push({modal: Main.modalCount, ...request}),
        onPasteParts: (parts, clips, copyOnly) => calls.push({parts, clips, copyOnly}),
        onAction: (id, clip) => calls.push({id, clip}),
        onStack: clip => calls.push({stack: clip.id}),
        onShelf: clips => calls.push({shelf: clips}),
        openPrefs: () => calls.push({prefs: true}),
    };
    const input = new Input();
    input.move(5, 700);
    const popup = new Popup(options);
    const context = {
        store, emojiIndex, settings, calls, options, popup, input,
        Popup, PasteStack, Indicator, ClipboardMonitor, Paster,
        anchor: {x: 300, y: 120, width: 2, height: 18},
        modalCount: Main.modalCount,
        last: () => calls.at(-1),
        item: () => popup._list.item,
        text: () => popup._searchBox.text,
        message: () => popup._footer._status.text,
        cellOf: matches => popup._list.getCell(popup._list.items.findIndex(matches)),
        select: matches => popup._list.select(popup._list.items.findIndex(matches)),
        press: async (...keys) => {
            input.press(...keys.map(key => Clutter[`KEY_${key}`]));
            await keysHandled(popup, input);
        },
        type: async text => {
            await input.type(text);
            await keysHandled(popup, input);
        },
        click: async (actor, button = Clutter.BUTTON_PRIMARY) => {
            const [x, y] = actor.get_transformed_position();
            const [width, height] = actor.get_transformed_size();
            input.move(x + width / 2, y + height / 2);
            await sleep(60);
            for (const state of [Clutter.ButtonState.PRESSED, Clutter.ButtonState.RELEASED])
                input._pointer.notify_button(GLib.get_monotonic_time(), button, state);
            await sleep(80);
        },
        open: async (first = 'clipboard') => {
            popup.close();
            popup.open(first, context.anchor);
            await sleep(200);
        },
    };
    return context;
}

// Keys make a round trip through IBus, which takes longer on a busy computer. One
// without a use, pressed after the others, tells when all have arrived.
async function keysHandled(popup, input) {
    await sleep(30);
    if (popup.isOpen) {
        let arrived = false;
        const id = popup._frame.actor.connect('captured-event', (_actor, event) => {
            // Without a text field, keys do not go to IBus.
            const isBack = ['qr', 'confirm'].includes(popup._mode) ||
                (event.get_flags() & Clutter.EventFlags.FLAG_INPUT_METHOD) !== 0;
            arrived ||= event.type() === Clutter.EventType.KEY_PRESS && isBack &&
                event.get_key_symbol() === Clutter.KEY_F12;
            return Clutter.EVENT_PROPAGATE;
        });
        // It goes to the app when Enter is just inserting an emoji, so try again.
        for (let i = 0; i < 20 && !arrived && popup.isOpen; i++) {
            input.press(Clutter.KEY_F12);
            for (let waited = 0; waited < 250 && !arrived && popup.isOpen; waited += 10)
                await sleep(10);
        }
        if (!arrived && popup.isOpen)
            throw new Error('The keys did not arrive');
        popup._frame.actor.disconnect(id);
    }
    await sleep(60);
}

async function openTimed({popup, anchor}, first) {
    const start = GLib.get_monotonic_time();
    popup.open(first, anchor);
    const end = await new Promise(resolve => {
        const id = global.stage.connect('after-paint', () => {
            global.stage.disconnect(id);
            resolve(GLib.get_monotonic_time());
        });
    });
    const time = (end - start) / 1000;
    report(`time ${first}: ${time} ms`);
    return time;
}

async function testOpening(t) {
    // The popup draws itself once, unseen.
    const {actor} = t.popup._frame;
    t.popup.prepare();
    await waitFor(() => actor.visible, 'the warm-up');
    check(!t.popup.isOpen && Main.modalCount === t.modalCount && actor.opacity === 1,
        'the warm-up is not seen and takes nothing over');
    await waitFor(() => !actor.visible, 'the end of the warm-up');
    await sleep(300);
    for (const first of ['clipboard', 'quill']) {
        report('first opening');
        await openTimed(t, first);
        await sleep(300);
        t.popup.close();
        await sleep(200);
    }
    const times = [];
    for (const first of ['clipboard', 'quill', 'clipboard', 'quill']) {
        t.popup.close();
        await sleep(200);
        times.push(await openTimed(t, first));
    }
    // Loose, as other tests may run at the same time.
    check(isQuick(Math.max(...times), 100), 'later openings are quick');

    await t.open();
    const {_frame: frame} = t.popup;
    check(t.popup.isOpen && Main.modalCount === t.modalCount + 1, 'open holds one grab');
    check(frame.panel.width === 380 && frame.panel.height === 420, 'size from the settings');
    check(frame.panel.y === t.anchor.y + t.anchor.height + 6, 'placed under the anchor');
    check(t.popup._scope === 'all' && t.popup._tabBar.scopes[0] === 'all', 'opens on All');
    await screenshot('clipboard');
}

// Left edge, centre and right edge of an actor, from the left of the panel.
function columnsOf(actor, panel) {
    const [x] = actor.get_transformed_position();
    const [left] = panel.get_transformed_position();
    const [width] = actor.get_transformed_size();
    return {left: x - left, middle: x - left + width / 2, right: x - left + width};
}

async function testAlignment(t) {
    const {popup} = t;
    const {panel} = popup._frame;
    const columns = actor => columnsOf(actor, panel);
    const near = (a, b) => Math.abs(a - b) <= 1;

    await t.open();
    const row = columns(popup._list.getCell(0));
    const tabs = columns(popup._tabBar.tabs);
    const header = columns(popup._searchBox.actor);
    const footer = columns(popup._footer.actor);
    for (const [name, box] of Object.entries({tabs, header, footer}))
        check(near(box.left, row.left) && near(box.right, row.right), `${name} as wide as the rows`);
    check(near(row.left, panel.width - row.right), `same space on the left and right (${row.left}, ${panel.width - row.right})`);

    const [iconColumn, labels] = popup._list.getCell(0).child.get_children();
    check(near(columns(popup._searchBox._icon).left, columns(iconColumn).middle - 8),
        'search icon above the row icons');
    check(near(columns(popup._searchBox._text).left, columns(labels).left),
        'search text above the row text');
    const image = t.cellOf(({clip}) => clip?.kind === 'image');
    check(near(columns(image.child.get_child_at_index(1)).left, columns(labels).left),
        'an image row starts its text where others do');

    const [upper, lower] = [0, 1].map(index => popup._list.getCell(index));
    const step = lower.get_transformed_position()[1] - upper.get_transformed_position()[1];
    check(upper.height === 43 && step === 47,
        `the highlights of two rows don't touch (${upper.height} of ${step})`);
    const bar = columns(popup._list.actor.get_children().find(
        child => child instanceof St.ScrollBar && child.height > child.width));
    check(bar.left >= row.right && bar.right <= panel.width,
        `the scroll bar lies beside the rows (${bar.left} to ${bar.right}, rows end at ${row.right})`);

    await t.open('quill');
    const start = popup._list.items.findIndex(({type}) => type === 'emoji');
    const first = columns(popup._list.getCell(start));
    const last = columns(popup._list.getCell(start + popup._list._columns - 1));
    check(near(first.left, panel.width - last.right), `the emoji grid is centred (${first.left}, ${panel.width - last.right})`);

    await t.press('Control_L', 'n');
    check(near(columns(popup._searchBox._text).left, columns(popup._form._text).left),
        'both fields of the form start at the same place');
    await sleep(200);
    check(panel.height < 200, `the form is only as tall as it needs (${panel.height})`);
    popup.close();
}

async function testListAndSearch(t) {
    const {popup, input} = t;
    await t.open();
    await t.press('Down');
    check(popup._list.selected === 1, 'Down selects the next row');
    await t.press('Up');
    for (let i = 0; i < 30; i++)
        input.press(Clutter.KEY_Down);
    await sleep(500);
    const cell = popup._list.getCell(30);
    const [, cellY] = cell.get_transformed_position();
    const [, listY] = popup._list.actor.get_transformed_position();
    check(popup._list.selected === 30 && cellY >= listY - 1 &&
        cellY + cell.height <= listY + popup._list.actor.height + 1, 'the selection stays visible');

    await t.press('Control_L', 'End');
    check(popup._list.selected === popup._list.items.length - 1, 'Ctrl+End goes to the last row');
    await t.press('Control_L', 'Home');
    check(popup._list.selected === 0, 'Ctrl+Home goes to the first');

    const top = popup._frame.panel.y;
    await t.type('email');
    check(t.item().type === 'quill' && t.item().clip.tag === 'email', 'exact Quill name first');
    await t.press('Escape');
    check(popup.isOpen && t.text() === '', 'Esc clears the query first');
    await t.type('note number 9');
    await sleep(150);
    check(popup._frame.panel.y === top, 'the search box stays in place while typing');
    const {text} = popup._list.getCell(0).child.get_child_at_index(1).get_first_child();
    check(text.startsWith('Older note number 9'), 'the text is intact with matches marked');
    await screenshot('search');
    await t.press('Escape');

    await t.type('note');
    await t.press('Tab');
    check(popup._scope === 'clipboard' &&
        popup._list.items.every(({type}) => type === 'clip'), 'Tab limits the search');
    await t.press('Shift_L', 'Tab');
    check(popup._scope === 'all', 'Shift+Tab goes back');
    await t.click(popup._tabBar._buttons.get('emoji'));
    check(popup._scope === 'emoji', 'clicking a tab limits the search');
    await t.press('Escape');
    await t.press('Escape');
    check(popup.isOpen && popup._scope === 'all', 'Esc goes back to All');
    await t.press('Escape');
    check(!popup.isOpen && Main.modalCount === t.modalCount, 'Esc closes and releases the grab');

    // Fewer results make the popup smaller.
    await t.open();
    await t.type('north entrance');
    await sleep(200);
    check(popup._frame.panel.height < 300, 'few results make it smaller');
    popup.close();
}

// Rows slide to their new places when the list changes, and are all there after.
async function testMoving(t) {
    const {popup, store} = t;
    const view = popup._list._view;
    const actors = () => view.builtLines.map(({actor}) => actor);
    const isAtRest = () => actors().every(actor =>
        actor.visible && actor.opacity === 255 && actor.translation_y === 0);
    const first = () => store.clips.find(({pinned}) => !pinned).id;
    await t.open();
    const id = first();
    t.select(({clip}) => clip?.id === id);
    store.remove(id);
    check(actors().some(actor => actor.translation_y > 0), 'the rows below move up');
    await sleep(300);
    check(isAtRest(), 'and arrive');
    popup._commands.undo();
    check(actors().some(actor => actor.translation_y < 0) &&
        actors().filter(({opacity}) => opacity < 255).length === 1, 'the restored row fades in');
    await sleep(300);
    check(isAtRest() && first() === id, 'and is there');
    popup._commands.reorder(1);
    popup._commands.reorder(1);
    await sleep(300);
    check(isAtRest(), 'moving twice ends well');

    // Rows just below the view exist after moving in the list. A change sets them
    // aside, and they are used again when they come into view.
    popup._list.moveLines(1);
    popup._list.moveLines(-1);
    popup._commands.reorder(-1);
    await sleep(300);
    popup._list.moveLines(7);
    await sleep(300);
    check(isAtRest(), 'no row is left out when scrolling on');
    popup.close();
    await sleep(50);
    await t.open();
    check(isAtRest(), 'nothing is left of a movement at the next opening');

    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    settings.set_string('reduced-motion', 'reduce');
    t.select(({clip}) => clip?.id === first());
    popup._commands.reorder(1);
    check(isAtRest(), 'nothing moves for someone who prefers less motion');
    popup._setScope('clipboard');
    check(popup._list.actor.translation_x === 0 && popup._list.actor.opacity < 255, 'but it still fades');
    settings.reset('reduced-motion');
    popup.close();
}

// Quill entries stay out of the way of the clips.
async function testQuillLast(t) {
    const {popup} = t;
    const types = () => popup._list.items.map(({type}) => type);
    await t.open();
    const start = types().indexOf('quill');
    check(types()[0] === 'clip' && start > 0 && types().slice(start).every(type => type === 'quill'),
        'Quill entries come after all clips');
    await t.press('Right');
    check(popup._scope === 'clipboard' && !types().includes('quill'), 'the Clipboard tab has none');
    await t.type('someone');
    check(t.item()?.type === 'quill' && t.item().clip.tag === 'email', 'but a search there finds them');
    popup.close();
}

async function testEmoji(t) {
    const {popup} = t;
    await t.open('quill');
    await screenshot('quill-and-emoji');
    await t.click(popup._tabBar._buttons.get('emoji'));
    await t.press('Right');
    await t.press('Down');
    check(popup._list.selected === 10, 'arrows move in the emoji grid');
    await screenshot('emoji');
    await t.click(popup._tabBar._groupButtons.get(3));
    check(popup._list.items.length > 0, 'emoji group listed');
    await t.type('heart');
    await t.press('Left');
    check(popup._list.selected === 0, 'Left edits the query');
    await t.press('Right');
    await t.press('Right');
    check(popup._list.selected === 1, 'Right at the end of the query moves in the grid');

    const badges = () => popup._list._view.builtLines.flatMap(line => line.badges);
    t.input._keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Alt_L,
        Clutter.KeyState.PRESSED);
    await sleep(100);
    check(badges().length === 9 && badges().every(({visible}) => visible),
        'holding Alt numbers the emoji');
    await screenshot('emoji-numbers');
    t.input._keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Alt_L,
        Clutter.KeyState.RELEASED);
    await sleep(100);
    check(badges().every(({visible}) => !visible), 'letting go hides the numbers');
    await t.press('Return');
    await sleep(100);
    check(t.last().emoji && t.last().modal === t.modalCount, 'Enter gives the keyboard back to paste');
    check(popup.isOpen && Main.modalCount === t.modalCount + 1, 'and the popup stays open');
    await t.type('sad');
    check(t.text() === 'sad', 'the next search replaces the last one');
    await t.press('Return');
    await t.press('Right');
    const count = t.calls.length;
    await t.press('Return');
    check(t.calls.length === count + 1 && t.last().emoji !== t.calls.at(-2).emoji,
        'the arrows go on from there');
    await t.press('Shift_L', 'Return');
    check(t.last().emoji && !popup.isOpen, 'Shift+Enter inserts and closes');

    // Left and Right between tabs.
    await t.open();
    check(popup._tabBar.scopes.join() === 'all,clipboard,emoji,quill', 'the order of the tabs');
    await t.press('Left');
    check(popup._scope === 'all', 'Left stops at the first tab');
    await t.press('Right');
    check(popup._scope === 'clipboard', 'Right goes to the next tab');
    await t.press('Right');
    check(popup._scope === 'emoji', 'and the next');
    await t.press('Left');
    check(popup._scope === 'clipboard', 'Left at the start of a row goes back');
    await t.press('Right');
    for (let i = 0; i < popup._list._columns; i++)
        await t.press('Right');
    check(popup._scope === 'quill', 'Right goes along the row and on to the next tab');
    await t.press('Right');
    check(popup._scope === 'quill', 'and stops at the last');

    // Alt is let go only after the emoji has been inserted.
    for (let i = 0; i < 2; i++) {
        await t.open('quill');
        check(badges().length > 0 && badges().every(({visible}) => !visible),
            'emoji are not numbered when it opens');
        await t.press('Alt_L', '9');
        check(t.last().emoji && popup.isOpen, 'Alt+9 inserts an emoji');
        popup.close();
        await sleep(200);
    }
}

async function testChoosing(t) {
    const {popup} = t;
    await t.open();
    const {clip} = popup._list.items[2];
    await t.press('Alt_L', '3');
    check(t.last().clip === clip && !t.last().plain && !popup.isOpen, 'Alt+3 pastes the third');
    await t.open();
    await t.press('Alt_L', 'Shift_L', '3');
    check(t.last().clip === clip && t.last().plain, 'Alt+Shift+3 pastes it as plain text');
    await t.open();
    await t.press('Shift_L', 'Return');
    check(t.last().plain, 'Shift+Enter pastes as plain text');
    await t.open();
    await t.press('Control_L', 'c');
    check(t.last().copyOnly && !popup.isOpen, 'Ctrl+C only copies');
    await t.open();
    t.select(({clip: other}) => other?.kind === 'image');
    await t.press('Shift_L', 'Return');
    check(t.last().clip.kind === 'image' && !t.last().plain, 'images have no plain text');

    t.settings.set_boolean('paste-directly', false);
    await t.open();
    check(t.message() === 'Enter to copy', 'the hint follows "Paste directly"');
    t.settings.reset('paste-directly');
    t.input.move(1200, 600);
    t.input.button(true);
    t.input.button(false);
    await sleep(80);
    check(!popup.isOpen && Main.modalCount === t.modalCount, 'a click outside closes');
}

// Choosing pastes into the app behind the popup, whichever way it is done.
async function testRealApp(t) {
    const monitor = new t.ClipboardMonitor({
        onClip: () => {}, isPaused: () => false, maxBytes: 1024 * 1024,
    });
    const paster = new t.Paster({monitor});
    const popup = new t.Popup({
        ...t.options,
        onPaste: ({clip, plain}) => paster.paste({text: clip.text, formats: [], plain}),
    });
    const client = spawnClient('editor');
    const window = await waitForWindow('editor');
    window.activate(global.get_current_time());
    await waitFor(() => Main.inputMethod.currentFocus, 'text focus');
    await sleep(300);

    const ways = {
        'a click': () => t.click(popup._list.getCell(2)),
        'arrows and Enter': async () => {
            await t.press('Down');
            await t.press('Down');
            await t.press('Return');
        },
        'Alt+3': () => t.press('Alt_L', '3'),
    };
    let expected = '';
    for (const [name, choose] of Object.entries(ways)) {
        popup.open('clipboard', t.anchor);
        await sleep(200);
        expected += popup._list.items[2].clip.text;
        await choose();
        await sleep(400);
        check(Main.inputMethod._surroundingText === expected, `${name} pastes into the app`);
    }
    popup.destroy();
    paster.destroy();
    monitor.destroy();
    client.get_subprocess().force_exit();
    await sleep(200);
}

async function testClipCommands(t) {
    const {popup, store} = t;
    await t.open();
    await t.type('north');
    const {id} = t.item().clip;
    await t.press('Control_L', 'space');
    check(t.last().stack === id && popup.isOpen, 'Ctrl+Space adds to the stack');
    await t.press('Control_L', 'p');
    check(store.get(id).pinned && t.item().clip.id === id, 'Ctrl+P pins and keeps the selection');
    await t.press('Escape');

    // Reorder, remove and undo
    const unpinned = () => store.clips.filter(clip => !clip.pinned).map(clip => clip.id);
    const [a, b] = unpinned();
    t.select(({clip}) => clip?.id === a);
    await t.press('Alt_L', 'Down');
    check(unpinned()[0] === b && unpinned()[1] === a && t.item().clip.id === a, 'Alt+Down moves down');
    await t.press('Alt_L', 'Up');
    check(unpinned()[0] === a, 'Alt+Up moves up');
    const before = store.clips.map(clip => clip.id).join();
    await t.press('Delete');
    check(!store.get(a) && popup.isOpen && t.message() === 'Removed', 'Delete removes and says so');
    check(popup._footer._undo.visible, 'an Undo button appears');
    check(!popup._footer._actions.child.get_layout().is_ellipsized(),
        'the buttons keep their whole text');
    await screenshot('removed');
    await t.press('Control_L', 'z');
    check(store.clips.map(clip => clip.id).join() === before && t.item().clip.id === a &&
        t.message().startsWith('Restored'), 'Ctrl+Z brings it back in its place');
    await t.press('Delete');
    await t.click(popup._footer._undo);
    check(store.get(a) && !popup._footer._undo.visible, 'so does the button');

    // The actions menu with the mouse
    const link = popup._list.items.findIndex(({clip}) => clip?.kind === 'link');
    popup._list.select(link);
    await sleep(200);
    await t.click(popup._list.getCell(link), Clutter.BUTTON_SECONDARY);
    check(popup._mode === 'actions', 'secondary click opens the actions');
    await screenshot('actions');
    await t.click(popup._list.getCell(0));
    check(t.last().id === 'open-link' && !popup.isOpen, 'a smart action runs after closing');
    await t.open();
    const [first] = unpinned();
    t.select(({clip}) => clip?.id === first);
    await t.click(popup._footer._actions);
    await t.type('move down');
    await t.click(popup._list.getCell(0));
    check(unpinned()[1] === first && popup.isOpen, 'moves down from the actions menu');
    await t.press('Control_L', 'comma');
    check(t.last().prefs && !popup.isOpen, 'Ctrl+, opens the settings');
}

// Questions before a Quill entry goes.
async function testConfirming(t) {
    const {popup, store} = t;
    const {id} = await store.addQuill('office', '4 Privet Drive');
    const isAsking = () => popup._confirmView.actor.visible && popup._mode === 'confirm';
    const label = () => global.stage.key_focus?.label;

    await t.open();
    t.select(({clip}) => clip?.id === id);
    await t.press('Delete');
    check(isAsking() && store.get(id) && label() === 'Delete', 'Delete asks first');
    await sleep(250);
    check(popup._frame._content.opacity === 255 && !popup._frame._lastPage, 'the page has turned');
    await screenshot('confirm');
    await t.press('Escape');
    check(!isAsking() && popup.isOpen && store.get(id) && t.item().clip.id === id, 'Esc keeps it');
    await t.press('Delete');
    await t.press('Left');
    check(label() === 'Cancel', 'the arrows go to the other button');
    await t.press('Return');
    check(!isAsking() && store.get(id), 'Cancel keeps it');
    await t.press('Delete');
    await t.press('Return');
    check(!isAsking() && !store.get(id) && popup.isOpen, 'Enter deletes it');
    check(t.message() === 'Removed', 'and says so');
    await t.press('Control_L', 'z');
    check(store.get(id)?.tag === 'office', 'which can be undone');

    t.select(({clip}) => clip?.id === id);
    await t.press('Control_L', 'p');
    check(isAsking() && store.get(id).tag, 'taking away its pin and name asks too');
    await t.press('Escape');

    // With the mouse, through the actions.
    await t.click(t.cellOf(({clip}) => clip?.id === id), Clutter.BUTTON_SECONDARY);
    const removing = popup._list.items.findIndex(({action}) => action.label === 'Remove');
    popup._list.select(removing);
    await sleep(200);
    await t.click(popup._list.getCell(removing));
    check(isAsking(), 'Remove in the actions asks');
    await sleep(200);
    await t.click(popup._confirmView._confirm);
    check(!store.get(id) && popup.isOpen, 'a click deletes it');

    const before = store.clips.length;
    await t.press('Control_L', 'Shift_L', 'Delete');
    check(isAsking() && store.clips.length === before, 'clearing the history asks');
    await sleep(250);
    const {_confirm: button} = popup._confirmView;
    const bottomOf = actor => actor.get_transformed_position()[1] + actor.get_transformed_size()[1];
    check(bottomOf(button) < bottomOf(popup._frame.panel), 'the page is as tall as its text needs');
    await screenshot('clear');
    await t.press('Return');
    check(store.clips.every(({pinned}) => pinned) && t.message() === 'History cleared',
        'and leaves what is pinned');
    await t.press('Control_L', 'z');
    check(store.clips.length === before, 'one undo brings all of it back');
    popup.close();
}

// Several clips at once.
async function testMarking(t) {
    const {popup, store} = t;
    const list = popup._list;
    const marked = () => list.marked.map(({id}) => id).join();
    const added = [];
    for (const text of ['three', 'two', 'one'])
        added.unshift(await store.add({text, formats: []}));
    const [one, two, three] = added.map(({id}) => id);

    await t.open();
    t.select(({clip}) => clip?.id === one);
    await t.press('Shift_L', 'Down');
    await t.press('Shift_L', 'Down');
    check(marked() === [one, two, three].join(), 'Shift+Down marks rows');
    await t.press('Shift_L', 'Up');
    check(marked() === [one, two].join() && t.item().clip.id === two, 'and going back takes the last one back');
    check(t.message() === '2 selected' && popup._footer._paste.visible, 'the footer says how many');
    await t.press('Down');
    await t.press('Control_L', 's');
    await screenshot('marked');
    await t.press('Control_L', 's');
    await t.type('three');
    await t.press('Control_L', 's');
    check(marked() === [one, two, three].join() && t.message() === '3 selected',
        'one more can be searched for, and the others stay marked');
    await t.press('Return');
    check(!popup.isOpen && t.last().parts.length === 1 && t.last().parts[0].text === 'one\ntwo\nthree',
        'Enter pastes them together');

    await t.open();
    check(marked() === '', 'nothing is marked the next time');
    const cell = id => t.cellOf(({clip}) => clip?.id === id);
    t.select(({clip}) => clip?.id === one);
    await t.press('Control_L', 's');
    await t.click(cell(three));
    check(marked() === [one, three].join() && popup.isOpen, 'then a click marks one more');
    await t.click(cell(three));
    await t.click(cell(two));
    await t.click(popup._footer._paste);
    check(t.last().parts?.[0].text === 'one\ntwo', 'the mouse can choose and paste them too');

    // With Shift, from the one marked last. Ctrl takes one away.
    await t.open();
    const holding = async (key, target) => {
        const notify = state => t.input._keyboard.notify_keyval(
            GLib.get_monotonic_time(), Clutter[`KEY_${key}`], state);
        notify(Clutter.KeyState.PRESSED);
        await sleep(60);
        await t.click(cell(target));
        notify(Clutter.KeyState.RELEASED);
        await sleep(60);
    };
    await holding('Control_L', one);
    await holding('Shift_L', three);
    check(marked() === [one, two, three].join(), 'Shift and a click mark all in between');
    await holding('Control_L', two);
    check(marked() === [one, three].join() && popup.isOpen, 'Ctrl and a click take one away');

    // To the shelf.
    const {length} = t.calls;
    await t.press('Control_L', 'd');
    check(t.calls.length === length + 1 && t.last().shelf.map(({id}) => id).join() ===
        [one, three].join() && marked() === '', 'Ctrl+D puts them on the shelf');

    await t.open();
    t.select(({clip}) => clip?.id === one);
    await t.press('Shift_L', 'Down');
    await t.press('Delete');
    check(!store.get(one) && !store.get(two) && marked() === '', 'Delete removes them');
    await t.press('Control_L', 'z');
    check(store.get(one) && store.get(two), 'and one undo brings them back');
    t.select(({clip}) => clip?.kind === 'image');
    await t.press('Control_L', 's');
    t.select(({clip}) => clip?.id === one);
    await t.press('Control_L', 's');
    const count = t.calls.length;
    await t.press('Control_L', 'c');
    check(t.calls.length === count && popup.isOpen, 'an image and a text are not copied together');
    await t.press('Escape');
    check(marked() === '' && popup.isOpen, 'Esc takes the marks away first');
    await t.press('Escape');
    check(!popup.isOpen, 'and then closes');
    store.remove(one, two, three);
}

async function testFiltersAndNotes(t) {
    const {popup, store} = t;
    await t.open();
    await t.click(popup._searchBox._filterButton);
    check(popup._mode === 'filters', 'the button lists the filters');
    await screenshot('filters');
    await t.click(t.cellOf(({action}) => action?.label === 'Images'));
    check(t.text() === 'image: ' && popup._list.items.every(({clip}) => clip?.kind === 'image'),
        'a click filters');
    await t.press('Control_L', 'f');
    await t.type('links');
    await t.press('Return');
    check(t.text() === 'link: ' && t.item().clip.kind === 'link', 'and so does the keyboard');
    await t.type('zzz');
    check(popup._list.items.at(-1).action?.label === 'Keep as a note', 'offers a note');
    await t.press('Escape');

    await t.type('buy oat milk');
    await t.press('Control_L', 'Return');
    await waitFor(() => t.message() === 'Note saved', 'the note');
    const note = store.clips.find(clip => clip.note);
    check(note?.text === 'buy oat milk' && t.item().clip === note && t.text() === '',
        'Ctrl+Enter keeps a note');
    await sleep(300);
    check(popup._frame.panel.height === 420, `the popup grows back (${popup._frame.panel.height})`);
    await screenshot('note');
    await t.type('note:');
    check(popup._list.items.length === 1 && t.item().clip === note, 'note: finds it');
    popup.close();
}

async function testQuill(t) {
    const {popup, store} = t;
    const quills = store.clips.filter(({tag}) => tag);
    quills.forEach(({id}) => store.remove(id));
    await t.open('quill');
    await t.click(popup._tabBar._buttons.get('quill'));
    check(popup._list.items.map(({action}) => action?.label).join() ===
        'Address,Email,Phone number,New Quill entry', 'an empty tab suggests entries');
    await sleep(200);
    await screenshot('quill-empty');
    await t.press('Down');
    await t.press('Return');
    check(popup._mode === 'form' && t.text() === 'Email' && popup._form.isFocused,
        'a suggestion fills in the name');
    await t.press('Escape');
    quills.forEach(() => store.undo());

    await t.open('quill');
    await t.type('wifi');
    check(popup._list.items.some(({action}) => action?.label === 'New Quill entry'), 'offers an entry');
    await t.press('Control_L', 'n');
    await t.type('first');
    await t.press('Shift_L', 'Return');
    await t.type('second');
    await sleep(200);
    const bottomOf = actor => actor.get_transformed_position()[1] + actor.get_transformed_size()[1];
    check(bottomOf(popup._footer.actor) < bottomOf(popup._frame.panel), 'the form grows with its text');
    await screenshot('form');
    await t.press('Return');
    await waitFor(() => popup._mode === 'search', 'entry to be saved');
    const wifi = store.quillNamed('wifi');
    check(wifi?.text === 'first\nsecond' && t.item().clip === wifi, 'entry saved and selected');

    // A name that is taken
    await t.press('Escape');
    await t.press('Control_L', 'n');
    await t.type('WiFi');
    await t.press('Tab');
    await t.type('third');
    await t.press('Return');
    check(popup._mode === 'form' && wifi.text !== 'third' && t.message().includes('taken'),
        'a taken name is not saved at once');
    await sleep(200);
    check(!popup._footer._status.clutter_text.get_layout().is_ellipsized() &&
        bottomOf(popup._footer.actor) < bottomOf(popup._frame.panel), 'the warning is shown in full');
    await screenshot('name-taken');
    await t.press('Tab');
    await t.type('2');
    await t.press('BackSpace');
    await t.press('Return');
    check(popup._mode === 'form' && wifi.text !== 'third', 'changing the name asks again');
    await t.press('Return');
    await waitFor(() => popup._mode === 'search', 'entry to be replaced');
    check(store.quillNamed('wifi').text === 'third' &&
        store.clips.filter(({tag}) => tag.toLowerCase() === 'wifi').length === 1, 'Enter again replaces');

    // Rename and edit
    await t.press('Control_L', 'e');
    await t.press('Tab');
    await t.press('End');
    await t.type('!');
    await t.click(popup._footer._save);
    check(store.quillNamed('wifi').text === 'third!', 'Ctrl+E edits the value');
    await t.press('Control_L', 't');
    await t.press('End');
    await t.type('2');
    await screenshot('tag');
    await t.press('Return');
    check(store.quillNamed('wifi2') && !store.quillNamed('wifi'), 'Ctrl+T renames');
    popup.close();
}

async function testPreview(t) {
    const {popup, store} = t;
    const {_preview: preview, _frame: frame} = popup;
    const {panel, card} = frame;
    const code = await store.add({text: 'if (a)\n    b();\n', formats: []});
    const long = await store.add({text: 'lorem ipsum dolor\n'.repeat(300000), formats: []});
    const line = await store.add({text: 'word '.repeat(10000), formats: []});
    await t.open();
    const go = async matches => {
        t.select(({clip}) => matches(clip));
        await sleep(400);
    };

    await go(clip => clip.kind === 'image');
    const row = t.cellOf(({clip}) => clip.kind === 'image');
    const middle = actor => actor.get_transformed_position()[1] + actor.get_transformed_size()[1] / 2;
    check(card.visible && card.x === panel.x + panel.width + 8, 'the card is beside the popup');
    check(card.y >= panel.y && Math.abs(middle(card) - middle(row)) <= 1 ||
        card.y === panel.y || card.y + card.height === panel.y + panel.height,
    'level with the row, or as close as the popup allows');
    const [width, height] = preview._picture.get_size();
    check(preview._picture.content && Math.abs(width / height - 456 / 256) < 0.02,
        'an image keeps its proportions');
    await screenshot('card-image');
    await go(clip => clip === code);
    check(card.visible && card.width < 250 && card.height < 86,
        `the card is as large as its text (${card.width} × ${card.height})`);
    await screenshot('card-code');
    await go(clip => clip.kind === 'color');
    check(!card.visible, 'no card when the row shows everything');

    for (const clip of [line, long]) {
        await go(other => other === clip);
        check(card.height === 420, 'a long text gets a tall card');
        for (let i = 0; i < 12; i++)
            await t.press('Shift_L', 'Page_Down');
        check(preview._scroll.vadjustment.value > 0 && preview._chunks.get_n_children() > 1,
            'Shift+Page Down scrolls and adds text');
    }
    await screenshot('card-text');
    const before = GLib.get_monotonic_time();
    popup._openActions();
    check(isQuick((GLib.get_monotonic_time() - before) / 1000, 50) && popup._mode === 'actions',
        'a 5 MB clip does not slow down the actions');
    await t.press('Escape');

    await go(clip => clip.kind === 'color');
    await t.press('Control_L', 'i');
    await sleep(300);
    check(card.visible && preview._facts.get('kind').value.text === 'Colour',
        'Ctrl+I shows the details of any clip');
    await screenshot('card-details');
    await t.press('Control_L', 'i');
    await sleep(500);
    check(!card.visible && !t.settings.get_boolean('show-preview'), 'and then hides the card');
    await t.click(popup._footer._preview);
    await sleep(300);
    check(card.visible && t.settings.get_boolean('show-preview'), 'the button does the same');
    popup.close();
    popup.open('clipboard', {x: 1000, y: 120, width: 2, height: 18});
    await go(clip => clip === long);
    check(card.x + card.width === panel.x - 8 && card.x >= 0 && panel.x + panel.width <= 1280,
        'goes to the side with more room');
    await screenshot('card-left');
    popup.close();
    [code, long, line].forEach(({id}) => store.remove(id));
}

// However many clips there are, only the rows in view exist.
async function testManyClips(t) {
    const {popup, store} = t;
    store.setHistoryLimit(1000);
    for (let i = 0; i < 900; i++)
        await store.add({text: `Clip number ${i} of many`, formats: []});
    await t.open();
    for (const [name, index] of [['the start', 0], ['the middle', 500], ['the end', 990]]) {
        popup._list.select(index);
        await sleep(300);
        const {clip} = t.item();
        const slowest = {};
        for (const [change, run] of [
            ['pinning', () => store.setPinned(clip.id, true)],
            ['unpinning', () => store.setPinned(clip.id, false)],
            ['removing', () => store.remove(t.item().clip.id)],
            ['undo', () => popup._commands.undo()],
        ]) {
            const start = GLib.get_monotonic_time();
            run();
            slowest[change] = (GLib.get_monotonic_time() - start) / 1000;
            await sleep(150);
        }
        report(`at ${name}`, slowest);
        check(isQuick(Math.max(...Object.values(slowest)), 60), `changes at ${name} are quick`);
        check(popup._list._view.builtLines.length < 25, 'few rows exist');
    }
    popup.close();
    store.setHistoryLimit(100);
}

// Holds Down over the whole list and looks at how much time each frame takes.
async function testSkimming(t) {
    await t.open();
    const work = [];
    let start = 0;
    const ids = [
        global.stage.connect('before-update', () => (start = GLib.get_monotonic_time())),
        global.stage.connect('after-update', () =>
            work.push((GLib.get_monotonic_time() - start) / 1000)),
    ];
    for (let i = 0; i < 95; i++) {
        t.input.press(Clutter.KEY_Down);
        await sleep(16);
    }
    await sleep(100);
    ids.forEach(id => global.stage.disconnect(id));
    work.sort((a, b) => a - b);
    const median = work[Math.floor(work.length / 2)];
    report(`skimming: median ${median} ms, longest ${work.at(-1)} ms per frame`);
    check(t.popup._list.selected === 95 && isQuick(median, 16), 'skimming keeps up with the screen');
    t.popup.close();
}

async function testSize(t) {
    const {popup, settings, input} = t;
    const size = () => ['popup-width', 'popup-height'].map(key => settings.get_int(key)).join();
    await t.open('quill');
    let layouts = 0;
    const layOut = popup._layOut.bind(popup);
    popup._layOut = () => {
        layouts++;
        layOut();
    };
    await t.press('Control_L', 'plus');
    await sleep(200);
    check(layouts === 1, `one layout for each step (${layouts})`);
    delete popup._layOut;
    check(size() === '418,462' && popup._frame.panel.width === 418, 'Ctrl++ makes it bigger');
    await t.press('Control_L', 'minus');
    await t.press('Control_L', 'KP_Subtract');
    check(size() === '342,378', `Ctrl+- makes it smaller (${size()})`);
    for (let i = 0; i < 12; i++)
        input.press(Clutter.KEY_Control_L, Clutter.KEY_KP_Add);
    await sleep(500);
    const area = Main.layoutManager.getWorkAreaForMonitor(0);
    const {panel} = popup._frame;
    check(size() === '640,720' && panel.x >= area.x && panel.y >= area.y &&
        panel.y + panel.height <= area.y + area.height, 'stops at the limits, inside the screen');
    await screenshot('large');
    await t.press('Control_L', '0');
    check(size() === '380,420', 'Ctrl+0 restores the default');

    input.move(400, 300);
    input._keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Control_L,
        Clutter.KeyState.PRESSED);
    await sleep(50);
    input._pointer.notify_discrete_scroll(GLib.get_monotonic_time(), Clutter.ScrollDirection.UP,
        Clutter.ScrollSource.WHEEL);
    await sleep(100);
    input._keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Control_L,
        Clutter.KeyState.RELEASED);
    check(size() === '418,462', `so does the wheel with Ctrl (${size()})`);
    settings.reset('popup-width');
    settings.reset('popup-height');
    popup.close();
}

async function readScreen() {
    const [content, scale] = await new Promise((resolve, reject) => {
        const shooter = new Shell.Screenshot();
        shooter.screenshot_stage_to_content((_object, result) => {
            try {
                resolve(shooter.screenshot_stage_to_content_finish(result));
            } catch (e) {
                reject(e);
            }
        });
    });
    const texture = content.get_texture();
    const stream = Gio.MemoryOutputStream.new_resizable();
    const pixbuf = await Shell.Screenshot.composite_to_stream(texture, 0, 0, -1, -1, scale,
        null, 0, 0, 1, stream);
    stream.close(null);
    const pixels = pixbuf.get_pixels();
    return (x, y) => pixels[y * pixbuf.rowstride + x * pixbuf.n_channels];
}

// Compares what is drawn with the output of the library, module by module.
async function checkQr(t, text, name) {
    const clip = await t.store.add({text, formats: []});
    await t.open();
    t.select(({clip: other}) => other === clip);
    await t.press('Control_L', 'q');
    await waitFor(() => t.popup._qr._code.content, 'the QR code');
    await sleep(400);
    await screenshot(name);

    const color = value => new GnomeQR.Color({red: value, green: value, blue: value, alpha: 255});
    const [bytes, count] = await GnomeQR.generate_qr_code_async(text, 0, color(255), color(0),
        GnomeQR.PixelFormat.RGBA_8888, GnomeQR.EccLevel.MEDIUM, null);
    const expected = bytes.toArray();
    const {_code: code, _paper: paper} = t.popup._qr;
    const [x, y] = code.get_transformed_position();
    const [width] = code.get_transformed_size();
    const module = width / count;
    check([x, y, module].every(Number.isInteger) && module >= 3,
        `${name}: modules are whole pixels (${count} of ${module} px)`);
    const [paperX, paperY] = paper.get_transformed_position();
    check(x - paperX >= 4 * module && y - paperY >= 4 * module, `${name}: has a quiet zone`);

    const pixelAt = await readScreen();
    let wrong = 0;
    for (let row = -4; row < count + 4; row++) {
        for (let column = -4; column < count + 4; column++) {
            const inside = Math.min(row, column) >= 0 && Math.max(row, column) < count;
            const value = inside ? expected[(row * count + column) * 4] : 255;
            // Both corners of a module, so that its edges are looked at too.
            for (const corner of [0, module - 1]) {
                if (pixelAt(x + column * module + corner, y + row * module + corner) !== value)
                    wrong++;
            }
        }
    }
    check(wrong === 0, `${name}: drawn as the library made it (${wrong} differences)`);
    await t.press('Escape');
    check(t.popup._mode === 'search', 'Esc leaves the QR code');
    t.popup.close();
}

async function testQr(t) {
    await checkQr(t, 'https://extensions.gnome.org/about/', 'qr');
    await checkQr(t, 'A longer text with emoji 😀, '.repeat(40), 'qr-long');
    const long = await t.store.add({text: 'x'.repeat(3000), formats: []});
    await t.open();
    t.select(({clip}) => clip === long);
    await t.press('Control_L', 'q');
    await sleep(300);
    check(t.popup._qr._caption.text === 'This text is too long for a QR code', 'says what is too long');
    await screenshot('qr-too-long');
    t.popup.close();
}

async function testSettings(t) {
    const {popup, settings} = t;
    await t.open();
    settings.set_strv('tabs', ['emoji', 'clipboard']);
    settings.set_string('popup-density', 'compact');
    settings.set_string('popup-style', 'light');
    settings.set_boolean('show-key-hints', false);
    settings.set_int('popup-width', 300);
    await sleep(250);
    check(popup._tabBar.scopes.join() === 'all,emoji,clipboard', 'tabs follow the settings');
    check(popup._frame.panel.width === 300, 'and the size');
    await screenshot('compact-light');
    await t.type('address');
    check(popup._list.items.every(({type}) => type !== 'quill' && type !== 'action'),
        'a hidden tab is not searched');
    settings.set_strv('tabs', ['quill']);
    check(!popup._tabBar.tabs.visible, 'a single tab needs no tab bar');
    settings.set_strv('tabs', []);
    check(popup._tabBar.scopes.length === 4, 'some tab always stays on');
    popup.close();
    settings.set_string('popup-position', 'pointer');
    t.input.move(200, 100);
    await sleep(50);
    popup.open('clipboard', t.anchor);
    check(popup._frame.panel.x === 200, 'opens at the pointer');
    popup.close();
    for (const key of settings.settings_schema.list_keys())
        settings.reset(key);

    const low = {x: 1270, y: 690, width: 2, height: 18};
    popup.open('clipboard', low);
    await sleep(200);
    const {panel} = popup._frame;
    check(panel.y + panel.height <= low.y && panel.x + panel.width <= 1280,
        'opens above the anchor at the bottom of the screen');
    popup.close();
}

async function testStyles(t) {
    const context = St.ThemeContext.get_for_stage(global.stage);
    const themes = 'resource:///org/gnome/shell/theme';
    for (const [name, uri] of [
        ['yaru', 'file:///usr/share/gnome-shell/theme/Yaru/gnome-shell.css'],
        ['light', `${themes}/gnome-shell-light.css`],
        ['high-contrast', `${themes}/gnome-shell-high-contrast.css`],
    ]) {
        const file = Gio.File.new_for_uri(uri);
        if (!shots || !file.query_exists(null))
            continue;
        const old = context.get_theme();
        const other = new St.Theme({default_stylesheet: file});
        other.load_stylesheet(source.get_child('stylesheet.css'));
        context.set_theme(other);
        await t.open();
        await screenshot(`style-${name}`);
        t.popup.close();
        await sleep(200);
        context.set_theme(old);
    }

    // As on a HiDPI screen
    t.settings.set_int('popup-width', 300);
    t.settings.set_int('popup-height', 300);
    context.scale_factor = 2;
    await t.open();
    check(t.popup._frame.panel.width === 600, 'scales with the screen');
    await screenshot('scale-2');
    await checkQr(t, 'https://gnome.org', 'qr-scale-2');
    context.scale_factor = 1;
    t.settings.reset('popup-width');
    t.settings.reset('popup-height');
}

async function testIndicator({settings, calls, click, modalCount, Indicator, PasteStack}) {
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
    check(indicator.width === indicator.height, 'the highlight of the icon is a circle');
    stack.push('1');
    stack.push('2');
    await sleep(50);
    check(indicator.width > indicator.height, 'and gets longer for a number');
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
    // Neither may reach the destroyed actors.
    settings.set_boolean('private-mode', false);
    stack.push('3');
}

async function testDestroying(t) {
    // The images are still loading, and the animation is still running.
    await openTimed(t, 'clipboard');
    t.popup.destroy();
    t.popup.destroy();
    await sleep(100);
    check(Main.modalCount === t.modalCount, 'destroy while open releases the grab');
    await t.store.addQuill('late', 'change after destroy');
    const popup = new t.Popup(t.options);
    popup.open('quill', t.anchor);
    await sleep(200);
    popup.close();
    popup.destroy();
    await sleep(200);
}

export function run() {
    return runTest(async () => {
        const context = await setUp();
        for (const test of [
            testOpening, testAlignment, testListAndSearch, testMoving, testQuillLast, testEmoji, testChoosing, testRealApp,
            testClipCommands, testConfirming, testMarking, testFiltersAndNotes, testQuill, testPreview, testManyClips, testSkimming, testSize,
            testQr, testSettings, testStyles, testIndicator, testDestroying,
        ]) {
            report(test.name);
            await test(context);
        }
        context.store.destroy();
    });
}
