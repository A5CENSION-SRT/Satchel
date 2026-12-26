// SPDX-License-Identifier: GPL-3.0-or-later
//
// The page of the shelf where a quick note is written.

import Gtk from 'gi://Gtk?version=4.0';

// `onSave` and `onCancel` are called by the buttons. The text stays until clear().
export class NoteEditor {
    constructor({_, onSave, onCancel}) {
        this._textView = new Gtk.TextView({
            accepts_tab: false,
            wrap_mode: Gtk.WrapMode.WORD_CHAR,
            top_margin: 8,
            bottom_margin: 8,
            left_margin: 12,
            right_margin: 12,
        });
        const frame = new Gtk.ScrolledWindow({
            child: this._textView,
            hscrollbar_policy: Gtk.PolicyType.NEVER,
            height_request: 96,
            overflow: Gtk.Overflow.HIDDEN,
            css_classes: ['card'],
        });

        const cancelButton = new Gtk.Button({label: _('Cancel'), css_classes: ['pill']});
        cancelButton.connect('clicked', onCancel);
        const saveButton = new Gtk.Button({
            label: _('Save note'),
            tooltip_text: _('Ctrl+Enter'),
            css_classes: ['pill', 'suggested-action'],
            sensitive: false,
        });
        saveButton.connect('clicked', onSave);
        this._textView.buffer.connect('changed', () => {
            saveButton.sensitive = !this.isBlank;
        });
        const buttons = new Gtk.Box({spacing: 12, halign: Gtk.Align.END});
        buttons.append(cancelButton);
        buttons.append(saveButton);

        this.widget = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 10,
            css_classes: ['note'],
        });
        this.widget.append(frame);
        this.widget.append(buttons);
    }

    get text() {
        return this._textView.buffer.text;
    }

    get isBlank() {
        return this.text.trim() === '';
    }

    focus() {
        this._textView.grab_focus();
    }

    paste() {
        this._textView.activate_action('clipboard.paste', null);
    }

    clear() {
        this._textView.buffer.text = '';
    }
}
