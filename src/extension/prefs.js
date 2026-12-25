// SPDX-License-Identifier: GPL-3.0-or-later

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences, gettext as _}
    from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {SERVICE_PATH, SERVICE_XML} from './service.js';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');

const ServiceProxy = Gio.DBusProxy.makeProxyWrapper(SERVICE_XML);

const TABS = ['clipboard', 'quill', 'emoji'];

const APPEARANCE_KEYS = [
    'popup-width', 'popup-height', 'popup-position', 'popup-style', 'popup-density',
    'show-key-hints',
];

// Where to look for shortcuts that are already taken.
const SYSTEM_SHORTCUT_SCHEMAS = [
    'org.gnome.desktop.wm.keybindings',
    'org.gnome.mutter.keybindings',
    'org.gnome.mutter.wayland.keybindings',
    'org.gnome.settings-daemon.plugins.media-keys',
    'org.gnome.shell.keybindings',
];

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

// Waits for a change over D-Bus, and tells the user when it did not work.
async function request(window, promise) {
    try {
        await promise;
        return true;
    } catch (e) {
        console.warn(`Satchel: ${e.message}`);
        window.add_toast(new Adw.Toast({
            title: _('That did not work. Check that Satchel is turned on.'),
        }));
        return false;
    }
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
        const shown = settings.get_strv('tabs').filter(tab => TABS.includes(tab));
        const save = tabs => settings.set_strv('tabs', tabs);
        const moved = (index, step) => {
            const tabs = [...shown];
            tabs.splice(index + step, 0, ...tabs.splice(index, 1));
            return tabs;
        };

        rows.forEach(row => group.remove(row));
        rows = [...shown, ...TABS.filter(tab => !shown.includes(tab))].map((tab, index) => {
            const isShown = index < shown.length;
            const up = iconButton('go-up-symbolic', _('Move Up'), () => save(moved(index, -1)));
            up.sensitive = isShown && index > 0;
            const down = iconButton('go-down-symbolic', _('Move Down'), () => save(moved(index, 1)));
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
            [up, down, toggle].forEach(widget => row.add_suffix(widget));
            return row;
        });
        rows.forEach(row => group.add(row));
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
    ].forEach(row => popup.add(row));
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
    const group = new Adw.PreferencesGroup({
        title: _('Quill Entries'),
        description: _('Saved text that you find by its name and paste'),
        header_suffix: iconButton('list-add-symbolic', _('Add Entry'),
            () => editQuill(window, service, ['', '', ''])),
    });
    const search = new Gtk.SearchEntry({placeholder_text: _('Search entries')});
    const searchGroup = new Adw.PreferencesGroup();
    searchGroup.add(search);
    page.add(searchGroup);
    page.add(group);

    let rows = [];
    const filter = () => {
        const query = search.text.trim().toLowerCase();
        rows.forEach(({row, content}) => {
            row.visible = content.includes(query);
        });
    };
    search.connect('search-changed', filter);

    const refresh = async () => {
        let quills = [];
        let running = true;
        try {
            [quills] = await service.ListQuillsAsync();
        } catch {
            // The Shell only answers here while the extension is on.
            running = false;
        }
        page.banner.revealed = !running;
        group.sensitive = running;
        searchGroup.visible = quills.length > 0;

        rows.forEach(({row}) => group.remove(row));
        rows = quills.map(quill => ({
            row: quillRow(window, service, quill),
            content: `${quill[1]}\n${quill[2]}`.toLowerCase(),
        }));
        rows.forEach(({row}) => group.add(row));
        filter();
    };
    // The service also emits this when the extension is turned on.
    service.connectSignal('Changed', refresh);
    page.connect('map', refresh);
    return page;
}

function quillRow(window, service, quill) {
    const [id, tag, text] = quill;
    const summary = text ? text.trim().split('\n', 1)[0].slice(0, 200) : _('Picture');
    const row = new Adw.ActionRow({
        title: GLib.markup_escape_text(tag, -1),
        subtitle: GLib.markup_escape_text(summary, -1),
        title_lines: 1,
        subtitle_lines: 1,
        activatable: true,
    });
    row.connect('activated', () => editQuill(window, service, quill));
    row.add_suffix(iconButton('user-trash-symbolic', _('Delete'), () => confirm(window,
        _('Delete This Entry?'), tag, _('Delete'),
        () => request(window, service.RemoveQuillAsync(id)))));
    return row;
}

// An empty id adds a new entry. Pictures have an id but no text to edit.
function editQuill(window, service, [id, tag, text]) {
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
        child: toolbarView,
        focus_widget: name,
        default_widget: save,
    });

    const validate = () => {
        save.sensitive = name.text.trim() !== '' &&
            (isPicture || view.buffer.text.trim() !== '');
    };
    name.connect('changed', validate);
    view.buffer.connect('changed', validate);
    validate();

    cancel.connect('clicked', () => dialog.close());
    save.connect('clicked', async () => {
        const newText = view.buffer.text;
        const saved = await request(window, id
            ? service.UpdateQuillAsync(id, name.text, newText)
            : service.AddQuillAsync(name.text, newText));
        // Keep what was typed when it could not be saved.
        if (saved)
            dialog.close();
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
    const status = new Adw.StatusPage({
        icon_name: 'preferences-desktop-keyboard-shortcuts-symbolic',
        title: _('Press the New Shortcut'),
        description: _('Esc cancels, Backspace removes the shortcut'),
    });
    const toolbarView = new Adw.ToolbarView({content: status});
    toolbarView.add_top_bar(new Adw.HeaderBar());
    const dialog = new Adw.Dialog({
        title: titles[key],
        content_width: 420,
        child: toolbarView,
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
            !(hasModifier || isFunctionKey))
            return Gdk.EVENT_STOP;

        const user = shortcutUser(settings, key, titles, plainKey, modifiers);
        if (user) {
            // Translators: a shortcut such as "Super+V", then what it does.
            status.description = GLib.markup_escape_text(_('%s is already taken: %s').format(
                Gtk.accelerator_get_label(plainKey, modifiers), user), -1);
            return Gdk.EVENT_STOP;
        }
        settings.set_strv(key, [Gtk.accelerator_name(plainKey, modifiers)]);
        dialog.close();
        return Gdk.EVENT_STOP;
    });
    dialog.add_controller(keys);

    // Shortcuts that already do something only reach the dialog this way.
    const toplevel = window.get_surface();
    toplevel.inhibit_system_shortcuts(null);
    dialog.connect('closed', () => toplevel.restore_system_shortcuts());
    dialog.present(window);
}

// What an accelerator already does, or null when it is free.
function shortcutUser(settings, ownKey, titles, keyval, modifiers) {
    const isSame = accelerator => {
        const [, otherKey, otherModifiers] = Gtk.accelerator_parse(accelerator);
        return otherKey === keyval && otherModifiers === modifiers;
    };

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

    const history = new Adw.PreferencesGroup({title: _('History')});
    const clear = new Adw.ButtonRow({title: _('Clear History…')});
    clear.add_css_class('destructive-action');
    clear.connect('activated', () => confirm(window, _('Clear the History?'),
        _('Pinned items and Quill entries are kept. This cannot be undone.'), _('Clear'),
        () => request(window, service.ClearHistoryAsync())));
    [
        switchRow(settings, 'private-mode', _('Private Mode'), _('Stop recording what you copy')),
        spinRow(settings, 'history-limit', _('Items to Keep'),
            _('Pinned items are always kept'), 10),
        spinRow(settings, 'max-clip-size', _('Largest Item'),
            _('In MiB. Larger copies are not recorded.'), 1),
        clear,
    ].forEach(row => history.add(row));
    page.add(history);
    return page;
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
