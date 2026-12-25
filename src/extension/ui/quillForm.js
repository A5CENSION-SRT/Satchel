// SPDX-License-Identifier: GPL-3.0-or-later

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {createFieldName} from './labels.js';

// The value field of a Quill entry, and the rules for saving one. Its name goes
// in the search box.
export class QuillForm {
    constructor({store, onKeyPress, onChanged}) {
        this._store = store;
        // The entry that may be replaced, as the user was told that it has the
        // same name.
        this._replaceable = null;

        this._entry = new St.Entry({
            style_class: 'satchel-entry',
            accessible_name: _('Value'),
            x_expand: true,
            // Grows with its text, as an entry centres text in spare room.
            y_align: Clutter.ActorAlign.START,
        });
        this._text = this._entry.clutter_text;
        this._text.set({
            single_line_mode: false,
            activatable: false,
            line_wrap: true,
            line_wrap_mode: Pango.WrapMode.WORD_CHAR,
        });
        this._text.connect('key-press-event', (_actor, event) => onKeyPress(event));
        this._text.connect('text-changed', onChanged);
        this._text.connect('cursor-changed', () => this._showCursor());

        const box = new St.BoxLayout();
        box.add_child(this._entry);
        this._scroll = new St.ScrollView({
            child: box,
            hscrollbar_policy: St.PolicyType.NEVER,
            overlay_scrollbars: true,
            x_expand: true,
            y_expand: true,
        });

        this.actor = new St.BoxLayout({
            style_class: 'satchel-form',
            orientation: Clutter.Orientation.VERTICAL,
            y_expand: true,
            visible: false,
        });
        this.actor.add_child(createFieldName(_('Value')));
        this.actor.add_child(this._scroll);
    }

    get value() {
        return this._text.text;
    }

    set value(text) {
        this._text.text = text;
    }

    get isFocused() {
        return this._text.has_key_focus();
    }

    focus() {
        this._entry.grab_key_focus();
    }

    // Names are unique. Returns whether saving has to wait for a second try, as
    // another entry has this name. `clip` is the one that gets the name.
    mustConfirm(name, clip = null) {
        const other = this._store.quillNamed(name);
        if (!other || other === clip || other === this._replaceable)
            return false;
        this._replaceable = other;
        return true;
    }

    // To be called when the name changes.
    cancelReplacing() {
        this._replaceable = null;
    }

    // Names a clip, and changes its text when one is given.
    rename(clip, name, text = null) {
        // The clip keeps its picture and formats, so it takes the place of the
        // other entry instead of lending it its text.
        if (this._replaceable)
            this._store.remove(this._replaceable.id);
        this._replaceable = null;
        this._store.setTag(clip.id, name);
        if (text !== null)
            this._store.setText(clip.id, text);
    }

    // Resolves to the clip. An entry with the same name gets the new text, unless
    // it is a picture, which has none.
    add(name, text) {
        if (this._replaceable?.kind === 'image')
            this._store.remove(this._replaceable.id);
        this._replaceable = null;
        return this._store.addQuill(name, text);
    }

    _showCursor() {
        if (!this.actor.mapped)
            return;
        const cursor = this._text.get_cursor_rect();
        const top = cursor.origin.y;
        const bottom = top + cursor.size.height + 2 * this._text.y;
        const {vadjustment} = this._scroll;
        if (top < vadjustment.value)
            vadjustment.value = top;
        else if (bottom > vadjustment.value + vadjustment.page_size)
            vadjustment.value = bottom - vadjustment.page_size;
    }
}
