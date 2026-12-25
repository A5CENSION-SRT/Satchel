// SPDX-License-Identifier: GPL-3.0-or-later

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {FILTERS} from '../lib/search.js';
import {createFieldName} from './labels.js';

const FILTER_WORDS = new RegExp(`^(\\s*(${FILTERS.map(({id}) => id).join('|')}):(?!//))*\\s*`, 'i');

// The entry at the top of the popup with the filter button beside it. It takes
// the search, and the name of a Quill entry in the modes 'tag' and 'form'.
export class SearchBox {
    constructor({onChanged, onKeyPress, onKeyRelease, onFilter}) {
        this.actor = new St.BoxLayout({
            style_class: 'satchel-header',
            orientation: Clutter.Orientation.VERTICAL,
        });
        this._name = createFieldName(_('Name'));
        this.actor.add_child(this._name);

        this._icon = new St.Icon({style_class: 'satchel-entry-icon'});
        this._entry = new St.Entry({style_class: 'satchel-entry', x_expand: true});
        this._text = this._entry.clutter_text;
        this._text.connect('key-press-event', (_actor, event) => onKeyPress(event));
        this._text.connect('key-release-event', (_actor, event) => onKeyRelease(event));
        this._changedId = this._text.connect('text-changed', onChanged);

        this._filterButton = new St.Button({
            style_class: 'satchel-button satchel-icon-button',
            accessible_name: _('Filter'),
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({gicon: new Gio.FileIcon({
                file: Gio.File.new_for_uri(import.meta.url).get_parent().get_child('filter-symbolic.svg'),
            })}),
        });
        this._filterButton.connect('clicked', onFilter);

        const line = new St.BoxLayout({style_class: 'satchel-header-line'});
        line.add_child(this._entry);
        line.add_child(this._filterButton);
        this.actor.add_child(line);
    }

    get text() {
        return this._text.text;
    }

    set text(text) {
        this._text.text = text;
        this._text.set_cursor_position(-1);
    }

    // Without calling onChanged.
    replaceText(text) {
        this._text.block_signal_handler(this._changedId);
        this.text = text;
        this._text.unblock_signal_handler(this._changedId);
    }

    // The text without the filters in front of it.
    get words() {
        return this.text.replace(FILTER_WORDS, '').trim();
    }

    get isFiltered() {
        return FILTER_WORDS.exec(this.text)[0].trim() !== '';
    }

    // What to choose from in the list of filters. `onChosen` gets the new text.
    getFilterChoices(onChosen) {
        const choices = FILTERS.map(({id, label, icon}) => ({
            label: _(label),
            icon,
            shortcut: `${id}:`,
            run: () => onChosen(`${id}: ${this.words}`),
        }));
        if (this.isFiltered) {
            choices.unshift({
                label: _('Everything'),
                icon: 'edit-clear-symbolic',
                run: () => onChosen(this.words),
            });
        }
        return choices;
    }

    // Whether Right would have nothing left to move over. When all is selected,
    // the text is there to be replaced, not to be moved in.
    get isCursorAtEnd() {
        const selection = this._text.get_selection();
        return selection ? selection === this.text
            : [-1, this.text.length].includes(this._text.cursor_position);
    }

    selectAll() {
        this._text.set_selection(0, -1);
    }

    focus() {
        this._entry.grab_key_focus();
    }

    sync(mode, scope) {
        const inForm = mode === 'form';
        const hint = this._getHint(mode, scope);
        this.actor.visible = !['qr', 'confirm'].includes(mode);
        this._name.visible = inForm;
        this._entry.hint_text = inForm ? '' : hint;
        this._entry.accessible_name = hint;
        this._icon.icon_name = mode === 'tag' ? 'user-bookmarks-symbolic' : 'edit-find-symbolic';
        // Without an icon, the name starts where the value below it does.
        this._entry.primary_icon = inForm ? null : this._icon;
        this._filterButton.visible = mode === 'search';
        this._filterButton.checked = this.isFiltered;
    }

    _getHint(mode, scope) {
        return {
            form: _('Name'),
            tag: _('Name'),
            actions: _('Search actions'),
            filters: _('Search filters'),
        }[mode] ?? {
            all: _('Search everything'),
            clipboard: _('Search Clipboard'),
            quill: _('Search Quill'),
            emoji: _('Search Emoji'),
        }[scope];
    }
}
