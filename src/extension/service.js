// SPDX-License-Identifier: GPL-3.0-or-later
//
// Lets the preferences, a process of its own, manage the Quill entries. They import
// this file too, so it must not import Shell modules.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const SERVICE_PATH = '/org/gnome/Shell/Extensions/Satchel';
// Bus name of the process that shows the extension settings.
const SETTINGS_WINDOW = 'org.gnome.Shell.Extensions';

// D-Bus signature of each method's reply.
const REPLIES = {
    ListQuills: '(a(sss))',
    AddQuill: '(s)',
    UpdateQuill: '()',
    RemoveQuill: '()',
    ClearHistory: '()',
};

export const SERVICE_XML = `
<node>
  <interface name="org.gnome.Shell.Extensions.Satchel">
    <method name="ListQuills">
      <arg type="a(sss)" direction="out" name="quills"/>
    </method>
    <method name="AddQuill">
      <arg type="s" direction="in" name="tag"/>
      <arg type="s" direction="in" name="text"/>
      <arg type="s" direction="out" name="id"/>
    </method>
    <method name="UpdateQuill">
      <arg type="s" direction="in" name="id"/>
      <arg type="s" direction="in" name="tag"/>
      <arg type="s" direction="in" name="text"/>
    </method>
    <method name="RemoveQuill">
      <arg type="s" direction="in" name="id"/>
    </method>
    <method name="ClearHistory"/>
    <signal name="Changed"/>
  </interface>
</node>`;

export class Service {
    constructor({store}) {
        this._store = store;
        this._lastQuills = JSON.stringify(this.ListQuills());
        this._storeChangedId = store.connect(() => this._onStoreChanged());
        this._settingsWindow = null;
        this._busWatchId = Gio.bus_watch_name_on_connection(Gio.DBus.session, SETTINGS_WINDOW,
            Gio.BusNameWatcherFlags.NONE,
            (_connection, _name, owner) => (this._settingsWindow = owner),
            () => (this._settingsWindow = null));
        this._dbusObject = Gio.DBusExportedObject.wrapJSObject(SERVICE_XML, this._createHandlers());
        this._dbusObject.export(Gio.DBus.session, SERVICE_PATH);
        // Tells preferences that are already open that the service is back.
        this._dbusObject.emit_signal('Changed', null);
    }

    destroy() {
        this._store.disconnect(this._storeChangedId);
        this._dbusObject.unexport();
        Gio.bus_unwatch_name(this._busWatchId);
    }

    // Any app on the session bus could read the entries otherwise.
    _createHandlers() {
        return Object.fromEntries(Object.entries(REPLIES).map(([method, signature]) => [
            `${method}Async`, async (args, invocation) => {
                if (invocation.get_sender() !== this._settingsWindow) {
                    invocation.return_dbus_error('org.freedesktop.DBus.Error.AccessDenied',
                        'Only the settings of Satchel may use this');
                    return;
                }
                try {
                    const result = await this[method](...args);
                    invocation.return_value(
                        new GLib.Variant(signature, signature === '()' ? [] : [result]));
                } catch (e) {
                    if (e instanceof GLib.Error)
                        invocation.return_gerror(e);
                    else
                        invocation.return_dbus_error('org.gnome.gjs.JSError', e.message);
                }
            },
        ]));
    }

    ListQuills() {
        return this._store.clips.filter(clip => clip.tag)
            .map(({id, tag, text}) => [id, tag, text]);
    }

    async AddQuill(tag, text) {
        requireValue(tag);
        requireValue(text);
        const clip = await this._store.addQuill(tag, text);
        return clip.id;
    }

    // An empty text stands for a picture, which stays as it is.
    UpdateQuill(id, tag, text) {
        this._requireQuill(id);
        requireValue(tag);
        const name = tag.trim();
        const owner = this._store.quillNamed(name);
        if (owner && owner.id !== id && name !== this._store.get(id).tag)
            throw invalidArgument('Another Quill entry has this name');
        this._store.setTag(id, name);
        this._store.setText(id, text);
    }

    RemoveQuill(id) {
        this._requireQuill(id);
        this._store.remove(id);
    }

    ClearHistory() {
        this._store.clearUnpinned();
    }

    _requireQuill(id) {
        if (!this._store.get(id)?.tag)
            throw invalidArgument('No such Quill entry');
    }

    _onStoreChanged() {
        const quills = JSON.stringify(this.ListQuills());
        if (quills === this._lastQuills)
            return;
        this._lastQuills = quills;
        this._dbusObject.emit_signal('Changed', null);
    }
}

function requireValue(value) {
    if (!value.trim())
        throw invalidArgument('A Quill entry needs a name and a text');
}

function invalidArgument(message) {
    return new GLib.Error(Gio.DBusError, Gio.DBusError.INVALID_ARGS, message);
}
