// SPDX-License-Identifier: GPL-3.0-or-later

import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {createDimLabel, createLabel} from './labels.js';

// Asks before something is done.
export class ConfirmView {
    constructor({onKeyPress, onCancel, onConfirm}) {
        this.actor = new St.BoxLayout({
            style_class: 'satchel-confirm',
            orientation: Clutter.Orientation.VERTICAL,
            accessible_role: Atk.Role.ALERT,
            // Receives the keys that the buttons do not use.
            reactive: true,
            visible: false,
        });
        this.actor.connect('key-press-event', (_actor, event) => onKeyPress(event));

        this._title = createLabel('', 'satchel-confirm-title');
        this._details = createDimLabel('');
        for (const label of [this._title, this._details]) {
            label.clutter_text.set({
                ellipsize: Pango.EllipsizeMode.NONE,
                line_wrap: true,
                line_wrap_mode: Pango.WrapMode.WORD_CHAR,
                line_alignment: Pango.Alignment.CENTER,
            });
            label.x_align = Clutter.ActorAlign.CENTER;
            this.actor.add_child(label);
        }

        const buttons = new St.BoxLayout({style_class: 'satchel-confirm-buttons'});
        buttons.layout_manager.homogeneous = true;
        this._cancel = this._createButton(_('Cancel'), onCancel);
        this._confirm = this._createButton('', onConfirm);
        this._confirm.add_style_class_name('satchel-destructive');
        buttons.add_child(this._cancel);
        buttons.add_child(this._confirm);
        this.actor.add_child(buttons);
    }

    // Call only while the view is visible.
    ask({title, details, label}) {
        this._title.text = title;
        this._details.text = details;
        this._confirm.label = label;
        this.actor.accessible_name = `${title} ${details}`;
        this._confirm.grab_key_focus();
    }

    switchButton() {
        (this._confirm.has_key_focus() ? this._cancel : this._confirm).grab_key_focus();
    }

    _createButton(label, onClicked) {
        const button = new St.Button({
            style_class: 'satchel-confirm-button',
            label,
            can_focus: true,
            x_expand: true,
        });
        button.connect('clicked', onClicked);
        return button;
    }
}
