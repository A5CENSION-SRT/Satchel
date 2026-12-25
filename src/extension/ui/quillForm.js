// SPDX-License-Identifier: GPL-3.0-or-later

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

// The value field of the Quill form. The name goes in the search entry.
export class ValueField {
    constructor({onKeyPress}) {
        this._entry = new St.Entry({
            style_class: 'satchel-entry satchel-value',
            hint_text: _('Value'),
            accessible_name: _('Value'),
            x_expand: true,
            // Grows with its text, as an entry centres text in spare room.
            y_align: Clutter.ActorAlign.START,
        });
        this.text = this._entry.clutter_text;
        this.text.set({
            single_line_mode: false,
            activatable: false,
            line_wrap: true,
            line_wrap_mode: Pango.WrapMode.WORD_CHAR,
        });
        this.text.connect('key-press-event', (_actor, event) => onKeyPress(event));
        this.text.connect('cursor-changed', () => this._showCursor());

        const box = new St.BoxLayout();
        box.add_child(this._entry);
        this.actor = new St.ScrollView({
            child: box,
            hscrollbar_policy: St.PolicyType.NEVER,
            overlay_scrollbars: true,
            x_expand: true,
            y_expand: true,
            visible: false,
        });
    }

    focus() {
        this._entry.grab_key_focus();
    }

    _showCursor() {
        if (!this.actor.mapped)
            return;
        const cursor = this.text.get_cursor_rect();
        const top = cursor.origin.y;
        const bottom = top + cursor.size.height + 2 * this.text.y;
        const {vadjustment} = this.actor;
        if (top < vadjustment.value)
            vadjustment.value = top;
        else if (bottom > vadjustment.value + vadjustment.page_size)
            vadjustment.value = bottom - vadjustment.page_size;
    }
}
