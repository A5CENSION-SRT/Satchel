// SPDX-License-Identifier: GPL-3.0-or-later

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences, gettext as _, ngettext}
    from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {exportQuills, MAX_BACKUP_SIZE, parseQuills} from './lib/backup.js';
import {foldName} from './lib/search.js';
import {SERVICE_PATH, SERVICE_XML} from './service.js';

Gio._promisify(Adw.AlertDialog.prototype, 'choose', 'choose_finish');
Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(Gio.File.prototype, 'query_info_async');
Gio._promisify(Gio.File.prototype, 'replace_contents_bytes_async', 'replace_contents_finish');
Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');
Gio._promisify(Gtk.FileDialog.prototype, 'open', 'open_finish');
Gio._promisify(Gtk.FileDialog.prototype, 'save', 'save_finish');

const ServiceProxy = Gio.DBusProxy.makeProxyWrapper(SERVICE_XML);

const TABS = ['clipboard', 'quill', 'emoji'];

const APPEARANCE_KEYS = [
    'popup-width', 'popup-height', 'popup-position', 'popup-style', 'popup-density',
    'show-key-hints', 'show-preview', 'popup-blur',
];

const BLUR_MY_SHELL = 'blur-my-shell@aunetx';

// Where to look for shortcuts that are already taken.
const SYSTEM_SHORTCUT_SCHEMAS = [
    'org.gnome.desktop.wm.keybindings',
    'org.gnome.mutter.keybindings',
    'org.gnome.mutter.wayland.keybindings',
    'org.gnome.settings-daemon.plugins.media-keys',
    'org.gnome.shell.keybindings',
];

// IBus takes these keys for its own emoji picker while a text field has focus.
const IBUS_EMOJI_SCHEMA = 'org.freedesktop.ibus.panel.emoji';
const IBUS_EMOJI_KEY = 'hotkey';

export default class SatchelPreferences extends ExtensionPreferences {
    async fillPreferencesWindow(window) {
        const settings = this.getSettings();
        // The handlers on settings only work while something refers to it.
        window._settings = settings;

        const service = await ServiceProxy.newAsync(Gio.DBus.session,
            'org.gnome.Shell', SERVICE_PATH, null,
            Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES | Gio.DBusProxyFlags.DO_NOT_AUTO_START);

        window.search_enabled = true;
        window.add(generalPage(settings));
        window.add(appearancePage(settings));
        window.add(quillPage(window, service));
        window.add(shortcutsPage(window, settings));
        window.add(clipboardPage(window, settings, service));
        window.add(shelfPage(settings));
    }
}

function iconButton(icon, tooltip, onClicked) {
    const button = new Gtk.Button({
        icon_name: icon,
        tooltip_text: tooltip,
        valign: Gtk.Align.CENTER,
        css_classes: ['flat'],
    });
    button.connect('clicked', onClicked);
    return button;
}

function showToast(window, title) {
    window.add_toast(new Adw.Toast({title, use_markup: false}));
}

// Waits for a change over D-Bus, and tells the user when it did not work.
async function request(window, promise) {
    try {
        await promise;
        return true;
    } catch (e) {
        showRequestError(window, e);
        return false;
    }
}

function showRequestError(window, e) {
    console.warn(`Satchel: ${e.message}`);
    showToast(window, _('That did not work. Check that Satchel is turned on.'));
}

function confirm(window, heading, body, label, onConfirmed) {
    const dialog = new Adw.AlertDialog({heading, body});
    dialog.add_response('cancel', _('Cancel'));
    dialog.add_response('confirm', label);
    dialog.set_response_appearance('confirm', Adw.ResponseAppearance.DESTRUCTIVE);
    dialog.connect('response::confirm', onConfirmed);
    dialog.present(window);
}

function switchRow(settings, key, title, subtitle = '') {
    const row = new Adw.SwitchRow({title, subtitle});
    settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

function spinRow(settings, key, title, subtitle, step) {
    const [, range] = settings.settings_schema.get_key(key).get_range().recursiveUnpack();
    const row = Adw.SpinRow.new_with_range(...range, step);
    row.title = title;
    row.subtitle = subtitle;
    settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

// The choices are in the order of the enum in the schema.
function enumRow(settings, key, title, choices) {
    const row = new Adw.ComboRow({title, model: Gtk.StringList.new(choices)});
    const update = () => {
        row.selected = settings.get_enum(key);
    };
    settings.connect(`changed::${key}`, update);
    update();
    row.connect('notify::selected', () => settings.set_enum(key, row.selected));
    return row;
}

// General

function generalPage(settings) {
    const page = new Adw.PreferencesPage({
        title: _('General'),
        icon_name: 'preferences-system-symbolic',
    });

    const topBar = new Adw.PreferencesGroup({title: _('Top Bar')});
    topBar.add(switchRow(settings, 'show-indicator', _('Show Icon'),
        _('Without it, open these settings from the popup or the Extensions app')));
    page.add(topBar);
    page.add(tabsGroup(settings));
    return page;
}

function tabsGroup(settings) {
    const titles = {
        clipboard: _('Clipboard'),
        quill: _('Quill'),
        emoji: _('Emoji'),
    };
    const group = new Adw.PreferencesGroup({
        title: _('Popup Tabs'),
        description: _('A tab that is off is left out of the search too'),
    });

    let rows = [];
    const refresh = () => {
        const focus = group.get_root()?.get_focus();
        const focused = rows.find(({row}) => focus === row || focus?.is_ancestor(row));

        const shown = settings.get_strv('tabs').filter(tab => TABS.includes(tab));
        const save = tabs => settings.set_strv('tabs', tabs);
        const moved = (index, step) => {
            const tabs = [...shown];
            tabs.splice(index + step, 0, ...tabs.splice(index, 1));
            return tabs;
        };

        rows.forEach(({row}) => group.remove(row));
        rows = [...shown, ...TABS.filter(tab => !shown.includes(tab))].map((tab, index) => {
            const isShown = index < shown.length;
            const up = iconButton('go-up-symbolic', _('Move Up'), () => save(moved(index, -1)));
            up.sensitive = isShown && index > 0;
            const down = iconButton('go-down-symbolic', _('Move Down'),
                () => save(moved(index, 1)));
            down.sensitive = isShown && index < shown.length - 1;
            const toggle = new Gtk.Switch({
                active: isShown,
                // One tab always stays on.
                sensitive: !isShown || shown.length > 1,
                valign: Gtk.Align.CENTER,
            });
            toggle.connect('notify::active', () => save(toggle.active
                ? [...shown, tab] : shown.filter(other => other !== tab)));

            const row = new Adw.ActionRow({title: titles[tab], activatable_widget: toggle});
            const controls = [up, down, toggle];
            controls.forEach(widget => row.add_suffix(widget));
            return {tab, row, controls};
        });
        rows.forEach(({row}) => group.add(row));

        // The keyboard focus stays with the tab, on the same control if it can.
        if (focused) {
            const {row, controls} = rows.find(({tab}) => tab === focused.tab);
            const same = focused.controls.indexOf(focus);
            const control = controls[same]?.sensitive
                ? controls[same] : controls.find(({sensitive}) => sensitive);
            (same < 0 ? row : control).grab_focus();
        }
    };
    settings.connect('changed::tabs', refresh);
    refresh();
    return group;
}

// Appearance

function appearancePage(settings) {
    const page = new Adw.PreferencesPage({
        title: _('Appearance'),
        icon_name: 'applications-graphics-symbolic',
    });

    const popup = new Adw.PreferencesGroup({title: _('Popup')});
    [
        spinRow(settings, 'popup-width', _('Width'), _('In pixels'), 10),
        spinRow(settings, 'popup-height', _('Largest Height'), _('In pixels'), 10),
        enumRow(settings, 'popup-position', _('Position'),
            [_('Text Cursor'), _('Pointer'), _('Centre of the Screen')]),
        enumRow(settings, 'popup-style', _('Style'), [_('System'), _('Light'), _('Dark')]),
        enumRow(settings, 'popup-density', _('Row Spacing'), [_('Comfortable'), _('Compact')]),
        switchRow(settings, 'show-key-hints', _('Keyboard Hints'),
            _('Show the available keys at the bottom of the popup')),
        switchRow(settings, 'show-preview', _('Preview'),
            _('Show the selected item beside the popup')),
    ].forEach(row => popup.add(row));
    const shell = new Gio.Settings({schema_id: 'org.gnome.shell'});
    if (shell.get_strv('enabled-extensions').includes(BLUR_MY_SHELL)) {
        popup.add(switchRow(settings, 'popup-blur', _('Blur'),
            _('Uses the effect chosen for menus in Blur my Shell')));
    }
    page.add(popup);

    const resetGroup = new Adw.PreferencesGroup();
    const reset = new Adw.ButtonRow({title: _('Reset Appearance')});
    reset.connect('activated', () => APPEARANCE_KEYS.forEach(key => settings.reset(key)));
    resetGroup.add(reset);
    page.add(resetGroup);
    return page;
}

// Quill

function quillPage(window, service) {
    const page = new Adw.PreferencesPage({
        title: _('Quill'),
        icon_name: 'document-edit-symbolic',
        banner: new Adw.Banner({
            title: _('Satchel is not running. Turn the extension on to manage Quill entries.'),
        }),
    });
    let quills = [];
    const edit = quill => editQuill(window, service, quill,
        name => quillsNamed(quills, name).find(([id]) => id !== quill[0]));
    const group = new Adw.PreferencesGroup({
        title: _('Quill Entries'),
        description: _('Saved text that you find by its name and paste'),
        header_suffix: iconButton('list-add-symbolic', _('Add Entry'), () => edit(['', '', ''])),
    });
    const search = new Gtk.SearchEntry({placeholder_text: _('Search entries')});
    const searchGroup = new Adw.PreferencesGroup();
    searchGroup.add(search);
    const exportRow = new Adw.ButtonRow({title: _('Export Entries…')});
    const importRow = new Adw.ButtonRow({title: _('Import Entries…')});
    const backup = new Adw.PreferencesGroup({
        title: _('Backup'),
        description: _('The file is not encrypted. Pictures are not included.'),
    });
    backup.add(exportRow);
    backup.add(importRow);
    page.add(searchGroup);
    page.add(group);
    page.add(backup);

    let rows = [];
    const filter = () => {
        const query = search.text.trim().toLowerCase();
        rows.forEach(({row, content}) => {
            row.visible = content.includes(query);
        });
    };
    search.connect('search-changed', filter);

    const refresh = async () => {
        let running = true;
        try {
            [quills] = await service.ListQuillsAsync();
        } catch {
            // The Shell only answers here while the extension is on.
            quills = [];
            running = false;
        }
        page.banner.revealed = !running;
        group.sensitive = running;
        backup.sensitive = running;
        searchGroup.visible = quills.length > 0;

        rows.forEach(({row}) => group.remove(row));
        rows = quills.map(quill => ({
            row: quillRow(window, service, quill, edit),
            content: `${quill[1]}\n${quill[2]}`.toLowerCase(),
        }));
        rows.forEach(({row}) => group.add(row));
        filter();
    };
    exportRow.connect('activated', () => transfer(window, exportFile(window, service)));
    let importing = false;
    importRow.connect('activated', async () => {
        // Not once for every entry.
        importing = true;
        await transfer(window, importFile(window, service));
        importing = false;
        refresh();
    });

    // The service also emits this when the extension is turned on.
    service.connectSignal('Changed', () => importing || refresh());
    page.connect('map', refresh);
    return page;
}

// Waits for an export or import, and shows its result or what went wrong.
async function transfer(window, promise) {
    try {
        showToast(window, await promise);
    } catch (e) {
        if (e instanceof GLib.Error && Gio.DBusError.is_remote_error(e))
            showRequestError(window, e);
        else if (!e.matches?.(Gtk.DialogError, Gtk.DialogError.DISMISSED))
            showToast(window, e.message);
    }
}

function backupDialog(title) {
    const filter = new Gtk.FileFilter({name: _('JSON files')});
    filter.add_suffix('json');
    return new Gtk.FileDialog({
        title,
        default_filter: filter,
        initial_name: 'satchel-quill.json',
    });
}

async function exportFile(window, service) {
    const [quills] = await service.ListQuillsAsync();
    const entries = quills.map(([, tag, text]) => ({tag, text})).filter(({text}) => text);
    const bytes = exportQuills(entries);

    const file = await backupDialog(_('Export Quill Entries')).save(window, null);
    await file.replace_contents_bytes_async(new GLib.Bytes(bytes), null, false,
        Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
    return ngettext('%d entry exported', '%d entries exported', entries.length)
        .format(entries.length);
}

async function importFile(window, service) {
    const file = await backupDialog(_('Import Quill Entries')).open(window, null);
    const info = await file.query_info_async('standard::size', Gio.FileQueryInfoFlags.NONE,
        GLib.PRIORITY_DEFAULT, null);
    if (info.get_size() > MAX_BACKUP_SIZE)
        throw new Error(_('The backup is too large'));
    const [contents] = await file.load_contents_async(null);
    const entries = parseQuills(contents);

    // Nothing changes before the whole file is read and the user has answered.
    const [quills] = await service.ListQuillsAsync();
    const added = [];
    const replaced = [];
    for (const {tag, text} of entries) {
        const sameName = quillsNamed(quills, tag);
        if (sameName.length === 0)
            added.push({tag, text});
        else if (!sameName.some(quill => quill[2] === text))
            replaced.push({tag, text, old: sameName[0]});
    }
    const answer = replaced.length > 0 ? await askToReplace(window, replaced) : 'keep';
    if (answer === 'cancel')
        return _('Nothing was imported');
    if (answer === 'keep')
        replaced.length = 0;

    for (const {tag, text} of added)
        await service.AddQuillAsync(tag, text);
    for (const {tag, text, old: [id, , oldText]} of replaced) {
        if (oldText) {
            await service.UpdateQuillAsync(id, tag, text);
        } else {
            // A picture can't be turned into text.
            await service.RemoveQuillAsync(id);
            await service.AddQuillAsync(tag, text);
        }
    }
    const count = added.length + replaced.length;
    return ngettext('%d entry imported', '%d entries imported', count).format(count);
}

function askToReplace(window, entries) {
    const names = entries.slice(0, 10).map(({tag}) => tag);
    if (entries.length > names.length)
        names.push('…');
    const dialog = new Adw.AlertDialog({
        heading: _('Replace Existing Entries?'),
        // Translators: followed by a list of names
        body: `${_('These names already have another text:')}\n${names.join('\n')}`,
        close_response: 'cancel',
    });
    dialog.add_response('cancel', _('Cancel'));
    dialog.add_response('keep', _('Keep Mine'));
    dialog.add_response('replace', _('Replace'));
    dialog.set_response_appearance('replace', Adw.ResponseAppearance.DESTRUCTIVE);
    return dialog.choose(window, null);
}

function quillsNamed(quills, name) {
    return quills.filter(([, tag]) => foldName(tag) === foldName(name));
}

function quillRow(window, service, quill, onEdit) {
    const [id, tag, text] = quill;
    const summary = text ? text.trim().split('\n', 1)[0].slice(0, 200) : _('Picture');
    const row = new Adw.ActionRow({
        title: GLib.markup_escape_text(tag, -1),
        subtitle: GLib.markup_escape_text(summary, -1),
        title_lines: 1,
        subtitle_lines: 1,
        activatable: true,
    });
    row.connect('activated', () => onEdit(quill));
    row.add_suffix(iconButton('user-trash-symbolic', _('Delete'), () => confirm(window,
        _('Delete This Entry?'), tag, _('Delete'),
        () => request(window, service.RemoveQuillAsync(id)))));
    return row;
}

// An empty id adds a new entry. Pictures have an id but no text to edit.
// findOther returns another entry that has a name already, if there is one.
function editQuill(window, service, [id, tag, text], findOther) {
    const isPicture = id !== '' && text === '';

    const name = new Adw.EntryRow({title: _('Name'), text: tag});
    const nameGroup = new Adw.PreferencesGroup();
    nameGroup.add(name);

    const view = new Gtk.TextView({
        wrap_mode: Gtk.WrapMode.WORD_CHAR,
        top_margin: 12,
        bottom_margin: 12,
        left_margin: 12,
        right_margin: 12,
    });
    view.buffer.text = text;
    const textGroup = new Adw.PreferencesGroup({title: _('Text'), visible: !isPicture});
    textGroup.add(new Gtk.ScrolledWindow({
        child: view,
        height_request: 200,
        overflow: Gtk.Overflow.HIDDEN,
        css_classes: ['card'],
    }));

    const content = new Adw.PreferencesPage();
    content.add(nameGroup);
    content.add(textGroup);

    const cancel = new Gtk.Button({label: _('Cancel')});
    const save = new Gtk.Button({label: _('Save'), css_classes: ['suggested-action']});
    const header = new Adw.HeaderBar({
        show_start_title_buttons: false,
        show_end_title_buttons: false,
    });
    header.pack_start(cancel);
    header.pack_end(save);

    const toolbarView = new Adw.ToolbarView({content});
    toolbarView.add_top_bar(header);
    const dialog = new Adw.Dialog({
        title: id ? _('Edit Entry') : _('New Entry'),
        content_width: 460,
        // Leaves room for the warning about the name.
        content_height: isPicture ? 220 : 450,
        child: toolbarView,
        focus_widget: name,
        default_widget: save,
    });

    // A name may stay as it is, even if an older version let two entries have it.
    const nameOwner = () => name.text.trim() === tag ? undefined : findOther(name.text);
    const validate = () => {
        nameGroup.description = nameOwner() ? _('Another entry has this name') : '';
        save.sensitive = name.text.trim() !== '' &&
            (isPicture || view.buffer.text.trim() !== '');
    };
    name.connect('changed', validate);
    view.buffer.connect('changed', validate);
    validate();

    const store = async replaced => {
        // A new entry takes over the place of the old one, unless that is a picture.
        if (replaced && (id || !replaced[2]))
            await service.RemoveQuillAsync(replaced[0]);
        if (id)
            await service.UpdateQuillAsync(id, name.text, view.buffer.text);
        else
            await service.AddQuillAsync(name.text, view.buffer.text);
    };
    const saveAndClose = async replaced => {
        // Keep what was typed when it could not be saved.
        if (await request(window, store(replaced)))
            dialog.close();
    };
    cancel.connect('clicked', () => dialog.close());
    save.connect('clicked', () => {
        const owner = nameOwner();
        if (owner) {
            confirm(window, _('Replace the Other Entry?'),
                _('The other entry named “%s” will be lost.').format(owner[1]),
                _('Replace'), () => saveAndClose(owner));
        } else {
            saveAndClose(null);
        }
    });
    dialog.present(window);
}

// Shortcuts

function shortcutsPage(window, settings) {
    const titles = {
        'open-clipboard': _('Open the clipboard'),
        'open-picker': _('Open Quill and emoji'),
        'copy-screen-text': _('Copy text from the screen'),
        'paste-next': _('Paste the next item from the paste stack'),
        'toggle-shelf': _('Show or hide the shelf'),
    };
    const page = new Adw.PreferencesPage({
        title: _('Shortcuts'),
        icon_name: 'preferences-desktop-keyboard-shortcuts-symbolic',
        banner: new Adw.Banner({
            title: _('No shortcuts are set. Choose at least one to open Satchel from the keyboard.'),
        }),
    });
    const group = new Adw.PreferencesGroup({
        title: _('Keyboard Shortcuts'),
        description: _('Select a row to choose a new shortcut'),
    });
    page.add(group);

    for (const [key, title] of Object.entries(titles)) {
        const label = new Adw.ShortcutLabel({
            disabled_text: _('Not set'),
            valign: Gtk.Align.CENTER,
        });
        const clear = iconButton('edit-clear-symbolic', _('Remove Shortcut'),
            () => settings.set_strv(key, []));
        const row = new Adw.ActionRow({title, activatable: true});
        row.add_suffix(label);
        row.add_suffix(clear);
        row.connect('activated', () => captureShortcut(window, settings, key, titles));
        group.add(row);

        const update = () => {
            [label.accelerator = ''] = settings.get_strv(key);
            clear.sensitive = label.accelerator !== '';
        };
        settings.connect(`changed::${key}`, update);
        update();
    }

    const updateBanner = () => {
        page.banner.revealed =
            Object.keys(titles).every(key => settings.get_strv(key).length === 0);
    };
    settings.connect('changed', updateBanner);
    updateBanner();
    return page;
}

function captureShortcut(window, settings, key, titles) {
    const freeKeys = new Gtk.Button({
        label: _('Take the Keys from IBus'),
        halign: Gtk.Align.CENTER,
        css_classes: ['pill', 'suggested-action'],
        visible: false,
    });
    const status = new Adw.StatusPage({
        icon_name: 'preferences-desktop-keyboard-shortcuts-symbolic',
        title: _('Press the New Shortcut'),
        description: _('Esc cancels, Backspace removes the shortcut'),
        child: freeKeys,
        css_classes: ['compact'],
    });
    const toolbarView = new Adw.ToolbarView({content: status});
    toolbarView.add_top_bar(new Adw.HeaderBar());
    const dialog = new Adw.Dialog({
        title: titles[key],
        content_width: 420,
        // Leaves room for the button, since a dialog does not grow with its content.
        content_height: 360,
        child: toolbarView,
    });

    let pressed = null;
    const save = () => {
        settings.set_strv(key, [Gtk.accelerator_name(...pressed)]);
        dialog.close();
    };
    freeKeys.connect('clicked', () => {
        freeIbusKeys(...pressed);
        save();
    });

    const keys = new Gtk.EventControllerKey({
        propagation_phase: Gtk.PropagationPhase.CAPTURE,
    });
    keys.connect('key-pressed', (_controller, keyval, keycode, state) => {
        const modifiers = state & Gtk.accelerator_get_default_mod_mask();
        if (modifiers === 0 && keyval === Gdk.KEY_Escape) {
            dialog.close();
            return Gdk.EVENT_STOP;
        }
        if (modifiers === 0 && keyval === Gdk.KEY_BackSpace) {
            settings.set_strv(key, []);
            dialog.close();
            return Gdk.EVENT_STOP;
        }

        // Shift changes the symbol of a key, but shortcuts name the unshifted one.
        const [found, plainKey] = dialog.get_display().translate_key(
            keycode, 0, keys.get_group());
        const isFunctionKey = plainKey >= Gdk.KEY_F1 && plainKey <= Gdk.KEY_F35;
        const hasModifier = (modifiers & ~Gdk.ModifierType.SHIFT_MASK) !== 0;
        // Also ignores modifier keys pressed on their own.
        if (!found || !Gtk.accelerator_valid(plainKey, modifiers) ||
            !(hasModifier || isFunctionKey)) {
            // The button has to work from the keyboard.
            return freeKeys.visible ? Gdk.EVENT_PROPAGATE : Gdk.EVENT_STOP;
        }

        pressed = [plainKey, modifiers];
        const user = shortcutUser(settings, key, titles, ...pressed);
        freeKeys.visible = !user &&
            ibusHotkeys().some(hotkey => isSameShortcut(hotkey, ...pressed));
        if (user || freeKeys.visible) {
            // Translators: a shortcut such as "Super+V", then what it does.
            status.description = GLib.markup_escape_text(_('%s is already taken: %s').format(
                Gtk.accelerator_get_label(...pressed), user ?? _('Emoji picker of IBus')), -1);
            freeKeys.grab_focus();
            return Gdk.EVENT_STOP;
        }
        save();
        return Gdk.EVENT_STOP;
    });
    dialog.add_controller(keys);

    // Shortcuts that already do something only reach the dialog this way.
    const toplevel = window.get_surface();
    toplevel.inhibit_system_shortcuts(null);
    dialog.connect('closed', () => toplevel.restore_system_shortcuts());
    dialog.present(window);
}

function isSameShortcut(accelerator, keyval, modifiers) {
    const [, otherKey, otherModifiers] = Gtk.accelerator_parse(accelerator);
    return otherKey === keyval && otherModifiers === modifiers;
}

// Null when IBus, or its emoji picker, is not installed.
function ibusSettings() {
    const schema = Gio.SettingsSchemaSource.get_default().lookup(IBUS_EMOJI_SCHEMA, true);
    return schema?.has_key(IBUS_EMOJI_KEY) ? new Gio.Settings({settings_schema: schema}) : null;
}

function ibusHotkeys() {
    return ibusSettings()?.get_strv(IBUS_EMOJI_KEY) ?? [];
}

function freeIbusKeys(keyval, modifiers) {
    ibusSettings().set_strv(IBUS_EMOJI_KEY,
        ibusHotkeys().filter(hotkey => !isSameShortcut(hotkey, keyval, modifiers)));
}

// What an accelerator already does, or null when it is free. IBus is not included.
function shortcutUser(settings, ownKey, titles, keyval, modifiers) {
    const isSame = accelerator => isSameShortcut(accelerator, keyval, modifiers);

    const own = Object.keys(titles).find(
        key => key !== ownKey && settings.get_strv(key).some(isSame));
    if (own)
        return titles[own];

    for (const id of SYSTEM_SHORTCUT_SCHEMAS) {
        const schema = Gio.SettingsSchemaSource.get_default().lookup(id, true);
        if (!schema)
            continue;
        const system = new Gio.Settings({settings_schema: schema});
        const taken = schema.list_keys().find(key => {
            const value = system.get_value(key);
            return value.is_of_type(new GLib.VariantType('as')) &&
                value.deepUnpack().some(isSame);
        });
        if (taken)
            return schema.get_key(taken).get_summary() ?? taken;
    }
    return null;
}

// Clipboard

function clipboardPage(window, settings, service) {
    const page = new Adw.PreferencesPage({
        title: _('Clipboard'),
        icon_name: 'edit-paste-symbolic',
    });

    const pasting = new Adw.PreferencesGroup({title: _('Pasting')});
    pasting.add(switchRow(settings, 'paste-directly', _('Paste Directly'),
        _('When off, a chosen item is only copied')));
    page.add(pasting);

    const history = new Adw.PreferencesGroup({title: _('History')});
    const clear = new Adw.ButtonRow({title: _('Clear History…')});
    clear.add_css_class('destructive-action');
    clear.connect('activated', () => confirm(window, _('Clear the History?'),
        _('Pinned items, notes and Quill entries are kept. ' +
            'You can undo this in the popup for 5 minutes.'), _('Clear'),
        () => request(window, service.ClearHistoryAsync())));
    [
        switchRow(settings, 'private-mode', _('Private Mode'), _('Stop recording what you copy')),
        spinRow(settings, 'history-limit', _('Items to Keep'),
            _('Pinned items are always kept'), 10),
        spinRow(settings, 'max-clip-size', _('Largest Item'),
            _('In MiB. Larger copies are not recorded.'), 1),
        autoClearRow(settings),
        clear,
    ].forEach(row => history.add(row));
    page.add(history);
    return page;
}

// A list, because stepping through numbers would pass by "1 day", which deletes
// most of the history at once.
function autoClearRow(settings) {
    const days = [0, 1, 7, 30, 90, 365];
    const current = settings.get_int('auto-clear-days');
    if (!days.includes(current))
        days.push(current);
    const row = new Adw.ComboRow({
        title: _('Delete Unused Items'),
        subtitle: _('Pinned items are always kept'),
        model: Gtk.StringList.new(days.map(count => count === 0
            ? _('Never') : ngettext('After %d day', 'After %d days', count).format(count))),
        selected: days.indexOf(current),
    });
    row.connect('notify::selected',
        () => settings.set_int('auto-clear-days', days[row.selected]));
    return row;
}

// Shelf and screen text

function shelfPage(settings) {
    const page = new Adw.PreferencesPage({
        title: _('Shelf and Text'),
        icon_name: 'folder-symbolic',
    });

    const shelf = new Adw.PreferencesGroup({title: _('Shelf')});
    shelf.add(switchRow(settings, 'shelf-on-drag', _('Show When Dragging'),
        _('Open the shelf when you drag something to the top bar')));
    page.add(shelf);

    const screenText = new Adw.PreferencesGroup({
        title: _('Text from the Screen'),
        description: _('Read on this computer by Tesseract'),
    });
    page.add(screenText);
    addLanguageRow(screenText, settings);
    return page;
}

async function addLanguageRow(group, settings) {
    let languages;
    try {
        languages = await installedLanguages();
    } catch {
        group.add(new Adw.ActionRow({
            title: _('Tesseract is not installed'),
            subtitle: _('Install the package “tesseract-ocr” to copy text from the screen'),
        }));
        return;
    }

    // Keep a value set by hand, such as "eng+deu".
    const current = settings.get_string('ocr-language');
    if (!languages.includes(current))
        languages.unshift(current);
    const row = new Adw.ComboRow({
        title: _('Language'),
        subtitle: _('More languages come with the “tesseract-ocr” language packages'),
        model: Gtk.StringList.new(languages),
        selected: languages.indexOf(current),
    });
    row.connect('notify::selected',
        () => settings.set_string('ocr-language', languages[row.selected]));
    group.add(row);
}

async function installedLanguages() {
    const process = Gio.Subprocess.new(['tesseract', '--list-langs'],
        Gio.SubprocessFlags.STDOUT_PIPE);
    const [output] = await process.communicate_utf8_async(null, null);
    // One code per line after a heading. "osd" only detects the page direction.
    return output.split('\n').filter(line => /^[\w/+-]+$/.test(line) && line !== 'osd');
}
