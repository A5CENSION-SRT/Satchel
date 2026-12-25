// SPDX-License-Identifier: GPL-3.0-or-later

import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {createDimLabel} from './labels.js';

// The line below the list: what just happened or can be done, and buttons.
export class Footer {
    constructor({onBack, onUndo, onSave, onPaste, onActions, onPreview, onSettings}) {
        this.actor = new St.BoxLayout({style_class: 'satchel-footer'});
        this._status = createDimLabel('', 'satchel-small');
        this._status.set({x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this.actor.add_child(this._status);

        this._back = this._addButton({label: _('Back')}, onBack);
        this._undo = this._addButton({}, onUndo);
        this._save = this._addButton({label: _('Save')}, onSave);
        this._paste = this._addButton({label: _('Paste')}, onPaste);
        this._actions = this._addButton({}, onActions);
        this._preview = this._addButton({
            style_class: 'satchel-button satchel-icon-button',
            icon_name: 'sidebar-show-right-symbolic',
            accessible_name: _('Preview'),
        }, onPreview);
        this._settings = this._addButton({
            style_class: 'satchel-button satchel-icon-button',
            icon_name: 'preferences-system-symbolic',
            accessible_name: _('Settings'),
        }, onSettings);
    }

    setHints(shown) {
        this._undo.label = shown ? _('Undo  Ctrl+Z') : _('Undo');
        this._actions.label = shown ? _('Actions  Ctrl+K') : _('Actions');
        // The text on the left gives way to the buttons.
        for (const button of [this._undo, this._actions])
            button.child.ellipsize = Pango.EllipsizeMode.NONE;
    }

    sync({mode, hasActions, hasMarks, canUndo, hasPreview, status}) {
        const searching = mode === 'search';
        this.actor.visible = mode !== 'confirm';
        this._back.visible = !searching;
        this._undo.visible = searching && canUndo && !hasMarks;
        this._paste.visible = searching && hasMarks;
        this._save.visible = mode === 'form' || mode === 'tag';
        this._actions.visible = searching && hasActions;
        this._preview.visible = searching;
        this._preview.checked = hasPreview;
        this._settings.visible = searching;
        this._status.text = status;
        this._status.clutter_text.set({ellipsize: Pango.EllipsizeMode.END, line_wrap: false});
    }

    // Shown until the next thing happens, and read out by screen readers.
    setMessage(text) {
        this._status.text = text;
        this._status.get_accessible().emit('notification', text, Atk.Live.POLITE);
    }

    // A message that must be read in full, on several lines if need be.
    setWarning(text) {
        this.setMessage(text);
        this._status.clutter_text.set({ellipsize: Pango.EllipsizeMode.NONE, line_wrap: true});
    }

    _addButton(params, onClicked) {
        const button = new St.Button({
            style_class: 'satchel-button',
            y_align: Clutter.ActorAlign.CENTER,
            ...params,
        });
        button.connect('clicked', onClicked);
        this.actor.add_child(button);
        return button;
    }
}
