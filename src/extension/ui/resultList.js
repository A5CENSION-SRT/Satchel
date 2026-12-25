// SPDX-License-Identifier: GPL-3.0-or-later

import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';

import {createLine} from './rows.js';

// Emoji share a line, everything else has its own.
function splitIntoLines(items, columns) {
    const lines = [];
    items.forEach((item, index) => {
        const line = lines.at(-1);
        if (item.type === 'emoji' && line?.length < columns && items[line[0]].type === 'emoji')
            line.push(index);
        else
            lines.push([index]);
    });
    return lines;
}

// A scrolling list of rows and emoji with one selected item.
export class ResultList {
    constructor({store, onSelect, onClick}) {
        this._store = store;
        this._onSelect = onSelect;
        this._onClick = onClick;
        this.columns = 1;
        // Lines are built as they are needed. A batch must fill the visible part.
        this.batch = 1;

        this._box = new St.BoxLayout({
            style_class: 'satchel-list',
            orientation: Clutter.Orientation.VERTICAL,
            accessible_role: Atk.Role.LIST,
        });
        this.actor = new St.ScrollView({
            child: this._box,
            hscrollbar_policy: St.PolicyType.NEVER,
            overlay_scrollbars: true,
            x_expand: true,
            y_expand: true,
        });
        this.actor.vadjustment.connect('notify::value', ({value, upper, page_size: page}) => {
            if (value + 2 * page > upper)
                this._buildLines(this._builtLines + this.batch);
        });
        this.clear();
    }

    clear() {
        this._box.destroy_all_children();
        this.items = [];
        this.selected = -1;
        this._lines = [];
        this._cells = [];
        this._builtLines = 0;
    }

    get item() {
        return this.items[this.selected] ?? null;
    }

    // Selects the clip with the given id, or else the item at `fallback`.
    setItems(items, selectedId = null, fallback = 0) {
        this.clear();
        this.items = items;
        this._lines = splitIntoLines(items, this.columns);
        this._buildLines(this.batch);

        const index = selectedId ? items.findIndex(({clip}) => clip?.id === selectedId) : -1;
        if (index < 0 && fallback === 0)
            this.actor.vadjustment.value = 0;
        this.select(index < 0 ? Math.min(fallback, items.length - 1) : index);
    }

    select(index, scroll = true) {
        const old = this._cells[this.selected];
        old?.remove_style_pseudo_class('selected');
        old?.remove_accessible_state(Atk.StateType.SELECTED);

        this.selected = index;
        this._onSelect();
        if (index < 0)
            return;

        // Keep a batch below the selection, for smooth scrolling.
        this._buildLines(this._lineOf(index) + this.batch);
        const cell = this._cells[index];
        cell.add_style_pseudo_class('selected');
        cell.add_accessible_state(Atk.StateType.SELECTED);
        if (scroll) {
            // Reading the allocation lays out lines that were just added.
            cell.get_allocation_box();
            ensureActorVisibleInScrollView(this.actor, cell);
        }
    }

    moveLines(step) {
        if (this.selected < 0)
            return;

        const current = this._lineOf(this.selected);
        const column = this.selected - this._lines[current][0];
        const target = Math.max(0, Math.min(current + step, this._lines.length - 1));
        if (target !== current)
            this.select(this._lines[target][Math.min(column, this._lines[target].length - 1)]);
    }

    moveInGrid(step) {
        if (this.items[this.selected + step]?.type === 'emoji')
            this.select(this.selected + step);
    }

    get isAtLineStart() {
        return this._lines[this._lineOf(this.selected)][0] === this.selected;
    }

    _lineOf(index) {
        return this._lines.findIndex(line => index <= line.at(-1));
    }

    _buildLines(count) {
        const end = Math.min(count, this._lines.length);
        for (; this._builtLines < end; this._builtLines++) {
            const indexes = this._lines[this._builtLines];
            const {line, cells} = createLine(indexes.map(i => this.items[i]), this._store);
            cells.forEach((cell, column) => this._addCell(cell, indexes[column]));
            this._box.add_child(line);
        }
    }

    _addCell(cell, index) {
        this._cells[index] = cell;
        // Follow motion instead of hover, so that a pointer that rests where
        // the popup opens or scrolls does not take over the selection.
        cell.connect('motion-event', () => {
            if (index !== this.selected)
                this.select(index, false);
            return Clutter.EVENT_PROPAGATE;
        });
        cell.connect('clicked', (_cell, button) => {
            this.select(index, false);
            this._onClick(button);
        });
    }
}
