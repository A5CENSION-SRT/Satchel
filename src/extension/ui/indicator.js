// SPDX-License-Identifier: GPL-3.0-or-later

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {PopupAnimation} from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {gettext as _, ngettext} from 'resource:///org/gnome/shell/extensions/extension.js';

export const Indicator = GObject.registerClass(
class SatchelIndicator extends PanelMenu.Button {
    _init({settings, stack, onOpen, onCopyScreenText, onToggleShelf, openPrefs}) {
        super._init(0.5, 'Satchel');
        this.add_style_class_name('satchel-indicator');

        this._settings = settings;
        this._stack = stack;

        const folder = Gio.File.new_for_uri(import.meta.url).get_parent();
        this._satchelIcon = new Gio.FileIcon({file: folder.get_child('satchel-symbolic.svg')});
        const box = new St.BoxLayout();
        this._icon = new St.Icon({
            style_class: 'system-status-icon',
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._countLabel = new St.Label({y_align: Clutter.ActorAlign.CENTER});
        box.add_child(this._icon);
        box.add_child(this._countLabel);
        this.add_child(box);

        this._addAction(_('Open Satchel'), onOpen);
        this._addAction(_('Copy Text From Screen'), onCopyScreenText);
        this._shelfItem = this._addAction(_('Shelf'), onToggleShelf);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._collectItem = new PopupMenu.PopupSwitchMenuItem(
            _('Collect Copies'), stack.collecting);
        this._collectItem.connect('toggled', (_item, state) => {
            stack.collecting = state;
        });
        this.menu.addMenuItem(this._collectItem);
        this._clearItem = this.menu.addAction('', () => stack.clear());

        this._privateItem = new PopupMenu.PopupSwitchMenuItem(_('Private Mode'), false);
        settings.bind('private-mode', this._privateItem, 'state', Gio.SettingsBindFlags.DEFAULT);
        this.menu.addMenuItem(this._privateItem);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._addAction(_('Settings'), openPrefs);

        settings.bind('show-indicator', this, 'visible', Gio.SettingsBindFlags.GET);
        settings.connectObject('changed::private-mode', () => this._syncIcon(), this);
        Main.panel.connectObject('notify::height', () => this._syncWidth(), this);
        this._stackId = stack.connect(() => this._syncStack());
        this.connect('destroy', () => stack.disconnect(this._stackId));
        this._syncIcon();
        this._syncStack();
    }

    // The settings outlive the actors, and would go on changing them.
    destroy() {
        Gio.Settings.unbind(this._privateItem, 'state');
        Gio.Settings.unbind(this, 'visible');
        super.destroy();
    }

    // Closes the menu first, so that its grab does not block the popup or the screen selection.
    _addAction(label, callback) {
        return this.menu.addAction(label, () => {
            this.menu.close(PopupAnimation.NONE);
            callback();
        });
    }

    setShelfCount(count) {
        this._shelfItem.label.text = count === 0 ? _('Shelf')
            : ngettext('Shelf (%d item)', 'Shelf (%d items)', count).format(count);
    }

    _syncIcon() {
        this._icon.gicon = this._settings.get_boolean('private-mode')
            ? new Gio.ThemedIcon({name: 'view-conceal-symbolic'}) : this._satchelIcon;
    }

    // Square, so that the highlight is a circle, unless a count is shown.
    _syncWidth() {
        this.width = this._countLabel.visible ? -1 : Main.panel.height;
    }

    _syncStack() {
        const count = this._stack.ids.length;
        this._collectItem.setToggleState(this._stack.collecting);
        this._countLabel.text = `${count}`;
        this._countLabel.visible = count > 0;
        this._syncWidth();
        this._clearItem.label.text = ngettext(
            'Clear Paste Stack (%d item)', 'Clear Paste Stack (%d items)', count).format(count);
        this._clearItem.visible = count > 0;
    }
});
