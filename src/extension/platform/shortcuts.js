// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import IBus from 'gi://IBus';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

const IBUS_EMOJI_SCHEMA = 'org.freedesktop.ibus.panel.emoji';

// What the user has been told since login. It is kept outside the class,
// because the Shell turns extensions off and on again with the screen lock.
const told = new Set();

// The same keys can be written in more than one way.
function parse(accelerator) {
    const [keyval, modifiers] = IBus.accelerator_parse(accelerator);
    return keyval ? `${keyval}+${modifiers}` : null;
}

// "<Super>period" becomes "Super+."
function getLabel(accelerator) {
    const [keyval] = IBus.accelerator_parse(accelerator);
    const char = IBus.keyval_to_unicode(keyval);
    const key = char > ' ' ? char.toUpperCase() : IBus.keyval_name(keyval);
    return [...accelerator.matchAll(/<(\w+)>/g)].map(([, name]) => name).concat(key).join('+');
}

// Asking for the keys is the only way to learn whether something in the Shell
// or another app has them.
function isFree(accelerator) {
    const action = global.display.grab_accelerator(accelerator, Meta.KeyBindingFlags.NONE);
    if (action === Meta.KeyBindingAction.NONE)
        return false;
    global.display.ungrab_accelerator(action);
    return true;
}

// Binds Satchel's shortcuts, and tells the user when one can't work.
export class Shortcuts {
    // handlers: {settings key: function}
    constructor({settings, handlers, openPrefs}) {
        this._settings = settings;
        this._handlers = handlers;
        this._openPrefs = openPrefs;
        this._bound = new Set();
        this._notifications = new Set();

        // The schema is missing when IBus is not installed.
        const schema = Gio.SettingsSchemaSource.get_default().lookup(IBUS_EMOJI_SCHEMA, true);
        this._ibusSettings = schema?.has_key('hotkey')
            ? new Gio.Settings({settings_schema: schema}) : null;

        for (const name of Object.keys(handlers)) {
            this._bind(name);
            settings.connectObject(`changed::${name}`, () => this._bind(name), this);
        }
        this._checkUnset();
    }

    destroy() {
        this._settings.disconnectObject(this);
        this._bound.forEach(name => Main.wm.removeKeybinding(name));
        this._notifications.forEach(notification => notification.destroy());
    }

    _bind(name) {
        if (this._bound.delete(name))
            Main.wm.removeKeybinding(name);

        const wanted = this._settings.get_strv(name).filter(parse);
        const free = wanted.filter(isFree);
        // Keys that are taken would go to either side, depending on chance.
        if (free.length > 0) {
            Main.wm.addKeybinding(name, this._settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
                Shell.ActionMode.NORMAL | Shell.ActionMode.POPUP, this._handlers[name]);
            this._bound.add(name);
        }
        wanted.filter(keys => !free.includes(keys)).forEach(keys => this._tellTaken(keys));
        this._checkIBus(free);
    }

    _tellTaken(keys) {
        this._tell(`taken ${keys}`,
            _('%s is already in use').replace('%s', getLabel(keys)),
            _('Another shortcut has these keys. Choose different ones for Satchel.'),
            _('Settings'), this._openPrefs);
    }

    // IBus opens its emoji picker with Super+. and Super+; while a text field
    // has the focus, before the Shell sees the keys.
    _checkIBus(wanted) {
        const own = wanted.map(parse);
        const clashing = this._ibusSettings?.get_strv('hotkey')
            .filter(keys => own.includes(parse(keys))) ?? [];
        for (const keys of clashing) {
            this._tell(`ibus ${keys}`,
                _('%s opens another emoji picker').replace('%s', getLabel(keys)),
                _('While you type, IBus uses these keys and Satchel does not get them.'),
                _('Use for Satchel'), () => {
                    this._ibusSettings.set_strv('hotkey', this._ibusSettings.get_strv('hotkey')
                        .filter(other => parse(other) !== parse(keys)));
                });
        }
    }

    // The build for extensions.gnome.org sets no shortcuts. Someone who has
    // cleared them has set the value, and needs no hint.
    _checkUnset() {
        const names = Object.keys(this._handlers);
        if (names.some(name => this._settings.get_strv(name).length > 0 ||
            this._settings.get_user_value(name)))
            return;
        this._tell('unset', _('Choose shortcuts for Satchel'),
            _('None are set yet, so it opens only from the top bar.'),
            _('Settings'), this._openPrefs);
    }

    _tell(id, title, body, button, onClick) {
        if (told.has(id))
            return;
        told.add(id);
        const source = MessageTray.getSystemSource();
        const notification = new MessageTray.Notification({source, title, body});
        notification.addAction(button, onClick);
        notification.connect('destroy', () => this._notifications.delete(notification));
        this._notifications.add(notification);
        source.addNotification(notification);
    }
}
