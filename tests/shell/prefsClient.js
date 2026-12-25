// SPDX-License-Identifier: GPL-3.0-or-later
//
// Started by prefs.js: opens Satchel's settings in GNOME's own dialog and uses
// them. Prints "ok NAME" or "fail NAME" for prefs.js, and commands to the Shell.

import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import {exit, programArgs} from 'system';

Gio.Resource.load('/usr/share/gnome-shell/org.gnome.Shell.Extensions.src.gresource')._register();
Adw.init();
imports.package.initFormat();
const {extensionManager} =
    await import('resource:///org/gnome/Shell/Extensions/js/extensionsService.js');
const {ExtensionPrefsDialog} =
    await import('resource:///org/gnome/Shell/Extensions/js/extensionPrefsDialog.js');

Gio._promisify(Gio.DBusConnection.prototype, 'call');

const [uuid] = programArgs;
const folder = GLib.Dir.make_tmp('satchel-prefs-XXXXXX');
const [IBUS_SCHEMA, IBUS_KEY] = ['org.freedesktop.ibus.panel.emoji', 'hotkey'];

const sleep = ms => new Promise(resolve => {
    GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, ms, resolve);
});

async function waitFor(callback, name) {
    for (let waited = 0; waited < 5000; waited += 25) {
        const value = await callback();
        if (value)
            return value;
        await sleep(25);
    }
    throw new Error(`Timed out waiting for ${name}`);
}

function equal(actual, expected, name) {
    const [a, b] = [actual, expected].map(value => JSON.stringify(value));
    print(a === b ? `ok ${name}` : `fail ${name}: expected ${b}, got ${a}`);
}

// Widgets

function* walk(widget) {
    yield widget;
    for (let child = widget.get_first_child(); child; child = child.get_next_sibling())
        yield* walk(child);
}

function find(root, type, matches = {}) {
    return walk(root).find(widget => widget instanceof type &&
        Object.entries(matches).every(([key, value]) => widget[key] === value));
}

function get(root, type, matches) {
    const widget = find(root, type, matches);
    if (!widget)
        throw new Error(`No ${type.name} with ${JSON.stringify(matches)}`);
    return widget;
}

const click = (root, matches) => get(root, Gtk.Button, matches).emit('clicked');
const activate = (root, title) => get(root, Adw.PreferencesRow, {title}).emit('activated');

// GNOME's process does the same to open the settings of an extension.
async function openWindow() {
    const reply = await Gio.DBus.session.call('org.gnome.Shell', '/org/gnome/Shell',
        'org.gnome.Shell.Extensions', 'GetExtensionInfo', new GLib.Variant('(s)', [uuid]),
        null, Gio.DBusCallFlags.NONE, -1, null);
    const [info] = reply.deepUnpack();
    const dialog = new ExtensionPrefsDialog(extensionManager.createExtensionObject(info));
    await new Promise(resolve => dialog.connect('loaded', resolve));
    dialog.present();
    await waitFor(() => dialog.is_active, 'window');
    return dialog;
}

// Satchel answers only the process that has this name.
await new Promise(resolve => Gio.bus_own_name(Gio.BusType.SESSION, 'org.gnome.Shell.Extensions',
    Gio.BusNameOwnerFlags.NONE, null, resolve, null));

// The row for Blur my Shell only shows up when that is turned on.
const shell = new Gio.Settings({schema_id: 'org.gnome.shell'});
const first = await openWindow();
equal(find(first, Adw.SwitchRow, {title: 'Blur'}) === undefined, true,
    'no blur without the extension');
first.close();
shell.set_strv('enabled-extensions',
    [...shell.get_strv('enabled-extensions'), 'blur-my-shell@aunetx']);
const window = await openWindow();
const settings = window._settings;
const {SERVICE_PATH, SERVICE_XML} =
    await import(extensionManager.lookup(uuid).dir.get_child('service.js').get_uri());
const service = Gio.DBusProxy.makeProxyWrapper(SERVICE_XML)(
    Gio.DBus.session, 'org.gnome.Shell', SERVICE_PATH);

const stranger = Gio.Subprocess.new(['gdbus', 'call', '--session', '--dest', 'org.gnome.Shell',
    '--object-path', SERVICE_PATH, '--method', 'org.gnome.Shell.Extensions.Satchel.ListQuills'],
Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE);
equal(stranger.communicate_utf8(null, null)[1].includes('AccessDenied'), true,
    'another app is refused');

const toasts = [];
window.add_toast = toast => toasts.push(toast.title);
const nextToast = async () => {
    await waitFor(() => toasts.length > 0, 'message');
    return toasts.shift();
};

const pages = Object.fromEntries(walk(window)
    .filter(widget => widget instanceof Adw.PreferencesPage).map(page => [page.title, page]));
async function show(title) {
    window.visible_page = pages[title];
    await waitFor(() => pages[title].get_mapped(), title);
    return pages[title];
}
const openDialog = () => waitFor(() => window.visible_dialog, 'dialog');
const dialogClosed = () => waitFor(() => !window.visible_dialog, 'dialog to close');

const entries = async () => (await service.ListQuillsAsync())[0]
    .map(([, tag, text]) => `${tag}=${text}`);
const rowTitles = page => walk(page).filter(widget => widget instanceof Adw.ActionRow)
    .map(row => row.title).toArray();

async function testTabs() {
    const page = await show('General');
    const row = title => get(page, Adw.ActionRow, {title});
    const button = (title, tooltip) => get(row(title), Gtk.Button, {tooltip_text: tooltip});
    const hasFocus = (title, widget) =>
        widget === window.get_focus() && widget.is_ancestor(row(title));

    button('Clipboard', 'Move Down').grab_focus();
    button('Clipboard', 'Move Down').emit('clicked');
    equal(settings.get_strv('tabs'), ['emoji', 'clipboard', 'quill'], 'a tab moves down');
    equal(hasFocus('Clipboard', button('Clipboard', 'Move Down')), true,
        'the focus stays on the button');
    button('Clipboard', 'Move Down').emit('clicked');
    equal(hasFocus('Clipboard', button('Clipboard', 'Move Up')), true,
        'at the end the focus goes to the other button');

    const toggle = () => get(row('Quill'), Gtk.Switch);
    toggle().grab_focus();
    toggle().active = false;
    equal(settings.get_strv('tabs'), ['emoji', 'clipboard'], 'a tab is turned off');
    equal(hasFocus('Quill', toggle()), true, 'the focus stays on the switch');
    row('Quill').grab_focus();
    row('Quill').activate();
    // The switch moves first, if animations are on.
    await waitFor(() => settings.get_strv('tabs').length === 3, 'the tab to be turned on');
    equal([settings.get_strv('tabs'), window.get_focus() === row('Quill')],
        [['emoji', 'clipboard', 'quill'], true], 'the focus stays on the row');

    const other = get(page, Adw.SwitchRow, {title: 'Show Icon'});
    other.grab_focus();
    const focus = window.get_focus();
    settings.reset('tabs');
    equal(window.get_focus() === focus, true, 'the focus is not taken from elsewhere');
}

async function testSettings() {
    let page = await show('Appearance');
    get(page, Adw.SwitchRow, {title: 'Preview'}).active = false;
    get(page, Adw.SwitchRow, {title: 'Blur'}).active = false;
    get(page, Adw.SpinRow, {title: 'Width'}).value = 500;
    equal([settings.get_boolean('show-preview'), settings.get_boolean('popup-blur'),
        settings.get_int('popup-width')], [false, false, 500], 'appearance');
    activate(page, 'Reset Appearance');
    equal([settings.get_boolean('show-preview'), settings.get_boolean('popup-blur'),
        settings.get_int('popup-width')], [true, true, 380], 'reset');

    page = await show('Clipboard');
    get(page, Adw.SwitchRow, {title: 'Paste Directly'}).active = false;
    equal(settings.get_boolean('paste-directly'), false, 'only copy');
    settings.reset('paste-directly');
    const days = get(page, Adw.ComboRow, {title: 'Delete Unused Items'});
    equal(days.selected_item.string, 'Never', 'auto-clear is off');
    days.selected = 3;
    equal([settings.get_int('auto-clear-days'), days.selected_item.string], [30, 'After 30 days'],
        'auto-clear');
    days.selected = 0;
    equal(settings.get_int('auto-clear-days'), 0, 'never');
}

async function testQuills() {
    const page = await show('Quill');
    await waitFor(() => rowTitles(page).includes('portrait'), 'list');

    click(page, {tooltip_text: 'Add Entry'});
    let dialog = await openDialog();
    equal(get(dialog, Gtk.Button, {label: 'Save'}).sensitive, false, 'an empty entry is not saved');
    get(dialog, Adw.EntryRow).text = ' home <b> ';
    get(dialog, Gtk.TextView).buffer.text = '12 Main Street';
    click(dialog, {label: 'Save'});
    await dialogClosed();
    await waitFor(() => rowTitles(page).includes('home &lt;b&gt;'), 'new row');
    equal(await entries(), ['portrait=', 'face=', 'home <b>=12 Main Street'], 'an entry is added');

    activate(page, 'home &lt;b&gt;');
    dialog = await openDialog();
    get(dialog, Adw.EntryRow).text = 'home';
    get(dialog, Gtk.TextView).buffer.text = '1 Side Street\nGround floor';
    click(dialog, {label: 'Save'});
    await dialogClosed();
    equal(await entries(), ['portrait=', 'face=', 'home=1 Side Street\nGround floor'], 'and edited');

    await waitFor(() => rowTitles(page).includes('home'), 'edited row');
    click(get(page, Adw.ActionRow, {title: 'home'}), {tooltip_text: 'Delete'});
    click(await openDialog(), {label: 'Delete'});
    await waitFor(async () => (await entries()).length === 2, 'entry to go');
    await dialogClosed();

    // A name that is taken.
    await service.AddQuillAsync('Home', 'first');
    const [, , [homeId]] = (await service.ListQuillsAsync())[0];
    await service.AddQuillAsync('office', 'second');
    await waitFor(() => rowTitles(page).includes('office'), 'rows');
    const fillIn = async (title, text) => {
        dialog = await openDialog();
        const nameGroup = get(dialog, Adw.PreferencesGroup);
        equal(nameGroup.description, '', 'no warning about a free name');
        get(dialog, Adw.EntryRow).text = title;
        get(dialog, Gtk.TextView).buffer.text = text;
        equal(nameGroup.description, 'Another entry has this name', 'a taken name is pointed out');
        click(dialog, {label: 'Save'});
        return waitFor(() => window.visible_dialog !== dialog && window.visible_dialog, 'question');
    };
    click(page, {tooltip_text: 'Add Entry'});
    click(await fillIn(' home', 'third'), {label: 'Cancel'});
    await waitFor(() => window.visible_dialog === dialog, 'editor');
    equal(await entries(), ['portrait=', 'face=', 'Home=first', 'office=second'], 'nothing is lost by asking');
    click(dialog, {label: 'Save'});
    await waitFor(() => window.visible_dialog !== dialog, 'question');
    click(window.visible_dialog, {label: 'Replace'});
    await dialogClosed();
    equal([await entries(), (await service.ListQuillsAsync())[0][2][0] === homeId],
        [['portrait=', 'face=', 'home=third', 'office=second'], true], 'the entry is replaced in its place');

    await waitFor(() => rowTitles(page).includes('home'), 'replaced row');
    activate(page, 'office');
    click(await fillIn('HOME', 'second'), {label: 'Replace'});
    await dialogClosed();
    equal(await entries(), ['portrait=', 'face=', 'HOME=second'], 'renaming can replace too');
    await waitFor(() => rowTitles(page).includes('HOME'), 'renamed row');
    activate(page, 'HOME');
    dialog = await openDialog();
    get(dialog, Adw.EntryRow).text = 'Home';
    click(dialog, {label: 'Save'});
    await dialogClosed();
    equal(await entries(), ['portrait=', 'face=', 'Home=second'], 'an entry does not block its own name');

    click(page, {tooltip_text: 'Add Entry'});
    click(await fillIn('Face', 'words'), {label: 'Replace'});
    await dialogClosed();
    equal(await entries(), ['portrait=', 'Home=second', 'Face=words'],
        'a picture is replaced when asked');

    const refused = async promise => {
        try {
            await promise;
            return false;
        } catch (e) {
            return e.matches(Gio.DBusError, Gio.DBusError.INVALID_ARGS);
        }
    };
    const [, [homeEntry], [faceEntry]] = (await service.ListQuillsAsync())[0];
    equal([
        await refused(service.UpdateQuillAsync(homeEntry, ' Portrait ', 'x')),
        await refused(service.AddQuillAsync(' ', 'x')),
        await refused(service.AddQuillAsync('x', '')),
        await refused(service.UpdateQuillAsync('missing', 'x', 'x')),
        await refused(service.RemoveQuillAsync('missing')),
    ], [true, true, true, true, true], 'the service refuses bad requests');
    await service.RemoveQuillAsync(homeEntry);
    await service.RemoveQuillAsync(faceEntry);
}

async function testBackup() {
    const page = await show('Quill');
    const file = Gio.File.new_for_path(`${folder}/backup.json`);
    const write = content => GLib.file_set_contents(file.get_path(), content);
    const backup = quills => JSON.stringify({format: 'satchel-quill', version: 1, entries: quills});
    // There is no portal here to show a file dialog.
    Gtk.FileDialog.prototype.save = async () => file;
    Gtk.FileDialog.prototype.open = async () => file;
    const importEntries = () => activate(page, 'Import Entries…');

    await service.AddQuillAsync('mail', 'me@example.org');
    await service.AddQuillAsync('phone', '+91 98765 43210');
    const before = await entries();
    activate(page, 'Export Entries…');
    equal(await nextToast(), '2 entries exported', 'export');
    const info = file.query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null);
    equal(info.get_attribute_uint32('unix::mode') & 0o777, 0o600, 'only the user can read it');

    importEntries();
    equal([await nextToast(), await entries()], ['0 entries imported', before], 'nothing is new');

    const quills = (await service.ListQuillsAsync())[0];
    await service.RemoveQuillAsync(quills.find(([, tag]) => tag === 'mail')[0]);
    importEntries();
    equal([await nextToast(), (await entries()).toSorted()],
        ['1 entry imported', before.toSorted()], 'a deleted entry comes back');
    await waitFor(() => rowTitles(page).includes('mail'), 'list to follow');

    for (const [content, message] of [
        ['{"format": "satch', 'This is not a backup of Quill entries'],
        [backup([{tag: 'new', text: 'x'}, {tag: 'worse'}]), 'Entry 2 is damaged'],
    ]) {
        write(content);
        importEntries();
        equal([await nextToast(), (await entries()).toSorted()], [message, before.toSorted()],
            'a damaged file changes nothing');
    }
    write(new TextEncoder().encode(backup([{tag: 'new', text: '#'}]))
        .map(byte => byte === '#'.charCodeAt(0) ? 0xff : byte));
    importEntries();
    equal([await nextToast(), (await entries()).toSorted()],
        ['This is not a backup of Quill entries', before.toSorted()], 'nor do damaged bytes');
    const huge = Gio.File.new_for_path(`${folder}/huge.json`);
    huge.create(Gio.FileCreateFlags.NONE, null).truncate(1024 ** 4, null);
    Gtk.FileDialog.prototype.open = async () => huge;
    importEntries();
    equal(await nextToast(), 'The backup is too large', 'a huge file is not read');
    Gtk.FileDialog.prototype.open = async () => file;

    write(backup([{tag: 'mail', text: 'new@example.org'}, {tag: 'portrait', text: 'words'},
        {tag: 'a & b', text: 'c'}]));
    importEntries();
    let dialog = await openDialog();
    equal(dialog.body, 'These names already have another text:\nmail\nportrait', 'question');
    click(dialog, {label: 'Cancel'});
    equal([await nextToast(), (await entries()).toSorted()],
        ['Nothing was imported', before.toSorted()], 'cancel');
    await dialogClosed();
    importEntries();
    dialog = await openDialog();
    click(dialog, {label: 'Keep Mine'});
    equal([await nextToast(), (await entries()).toSorted()],
        ['1 entry imported', ['a & b=c', ...before].toSorted()], 'keep');
    await dialogClosed();
    importEntries();
    dialog = await openDialog();
    click(dialog, {label: 'Replace'});
    equal([await nextToast(), (await entries()).toSorted()], ['2 entries imported',
        ['a & b=c', 'mail=new@example.org', 'phone=+91 98765 43210', 'portrait=words']], 'replace');
    await dialogClosed();

    Gtk.FileDialog.prototype.open = () => Promise.reject(
        new GLib.Error(Gtk.DialogError, Gtk.DialogError.DISMISSED, 'Dismissed'));
    importEntries();
    await sleep(200);
    equal(toasts, [], 'closing the file dialog shows no error');
}

async function testShortcuts() {
    const page = await show('Shortcuts');
    let isAllowed = false;
    const capture = async title => {
        activate(page, title);
        const dialog = await openDialog();
        if (!isAllowed)
            print('allow');
        isAllowed = true;
        await sleep(500);
        return dialog;
    };
    const press = async keys => {
        print(`press ${keys}`);
        await sleep(300);
    };
    const status = dialog => get(dialog, Adw.StatusPage).description;

    let dialog = await capture('Show or hide the shelf');
    await press('Super_L F9');
    await dialogClosed();
    equal(settings.get_strv('toggle-shelf'), ['<Super>F9'], 'a free shortcut is taken');

    dialog = await capture('Open the clipboard');
    await press('Super_L F9');
    equal(status(dialog), 'Super+F9 is already taken: Show or hide the shelf', 'own shortcut');
    await press('Super_L l');
    equal(status(dialog).startsWith('Super+L is already taken'), true, 'system shortcut');
    await press('Escape');
    await dialogClosed();
    equal(settings.get_strv('open-clipboard'), ['<Super>x'], 'Esc changes nothing');

    if (Gio.SettingsSchemaSource.get_default().lookup(IBUS_SCHEMA, true)) {
        const ibus = new Gio.Settings({schema_id: IBUS_SCHEMA});
        ibus.set_strv(IBUS_KEY, ['<Super>period', '<Super>semicolon']);
        settings.set_strv('open-picker', []);
        dialog = await capture('Open Quill and emoji');
        await press('Super_L period');
        await dialogClosed();
        // The Shell notices the new shortcut, and this process its answer, a moment later.
        await waitFor(() => ibus.get_strv(IBUS_KEY).length === 1, 'the keys of IBus');
        equal([ibus.get_strv(IBUS_KEY), settings.get_strv('open-picker')],
            [['<Super>semicolon'], ['<Super>period']], 'Satchel takes these keys from IBus');
    }

    dialog = await capture('Show or hide the shelf');
    await press('BackSpace');
    await dialogClosed();
    equal(settings.get_strv('toggle-shelf'), [], 'Backspace removes a shortcut');
}

async function testService() {
    let page = await show('Clipboard');
    activate(page, 'Clear History…');
    const dialog = await openDialog();
    click(dialog, {label: 'Clear'});
    await dialogClosed();

    page = await show('Quill');
    print('disable');
    settings.set_boolean('private-mode', true);
    await sleep(300);
    click(page, {tooltip_text: 'Add Entry'});
    const editor = await openDialog();
    get(editor, Adw.EntryRow).text = 'x';
    get(editor, Gtk.TextView).buffer.text = 'x';
    click(editor, {label: 'Save'});
    equal(await nextToast(), 'That did not work. Check that Satchel is turned on.',
        'saving fails softly while the extension is off');
    editor.force_close();
    await show('General');
    await show('Quill');
    await waitFor(() => page.banner.revealed, 'banner');
    equal(rowTitles(page).length, 0, 'no entries while the extension is off');
    print('enable');
    await waitFor(() => !page.banner.revealed && rowTitles(page).length === 4,
        'entries to come back');
    print('ok the list comes back with the extension');
    settings.set_boolean('private-mode', false);
}

let status = 0;
try {
    equal(Object.keys(pages).filter(title => title),
        ['General', 'Appearance', 'Quill', 'Shortcuts', 'Clipboard', 'Shelf and Text'],
        'all pages are there');
    await testTabs();
    await testSettings();
    await testQuills();
    await testBackup();
    await testShortcuts();
    await testService();
} catch (e) {
    printerr(`${e.message}\n${e.stack}`);
    status = 1;
}
GLib.spawn_command_line_sync(`rm -rf ${folder}`);
exit(status);
