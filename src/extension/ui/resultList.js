// SPDX-License-Identifier: GPL-3.0-or-later

import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {SOFTLY, sliding} from '../platform/motion.js';
import {LineView} from './lineView.js';
import {
    createHeading, createLine, createSample, getSignature, showsWholeClip,
} from './rows.js';

// From stylesheet.css: the size of an emoji, and the least height of the parts
// around the list.
const EMOJI_SIZE = 39;
const OTHER_HEIGHT = 120;
const SLIDE_DISTANCE = 16;

// A list of rows and emoji with one selected item. It is made of lines: emoji
// share one, everything else has its own.
export class ResultList {
    // getClips returns all clips, in the order they are listed in.
    constructor({images, getClips, onSelect, onClick}) {
        this._getClips = getClips;
        this._onSelect = onSelect;
        this._onClick = onClick;
        this._options = {images, query: '', compact: false, cellWidth: 0, margin: 0};
        this._heights = {};

        this._view = new LineView({
            create: line => this._createLine(line),
            getSignature: line => line.heading ?? getSignature(line, this._options),
            getKey: ({items: [item]}) => item?.clip?.id,
            onPlaced: (built, line) => this._onPlaced(built, line),
        });
        this.actor = this._view.actor;
        this.actor.accessible_role = Atk.Role.LIST;
        this.items = [];
        this.selected = -1;
        this._selectedCell = null;
        this._lines = [];
        this._lineOfItem = [];
        // Ids of the clips that are chosen to be pasted together. They stay chosen
        // while a search hides them.
        this._marked = new Set();
    }

    // `width` is that of the list, `height` that of the whole popup.
    configure({compact, width, height}) {
        this._options.compact = compact;
        // The emoji share the whole width. What remains is left on both sides.
        this._columns = Math.floor(width / EMOJI_SIZE);
        this._options.cellWidth = Math.floor(width / this._columns);
        this._options.margin = (width - this._columns * this._options.cellWidth) / 2;
        this._width = width;
        this._height = height - OTHER_HEIGHT;
    }

    // To be called when the popup is closed. Rows are kept, as most of them are
    // shown again next time, but not the images, which take much memory.
    release() {
        this._markSelected(null);
        // Alt may be let go when the keys go to the app again.
        this.showBadges(false);
        this._view.destroyLines(({hasImage}) => hasImage);
    }

    // Finishes the work that setItems() left for later.
    tidy() {
        this._view.tidy();
    }

    get item() {
        return this.items[this.selected] ?? null;
    }

    // The marked clips, also those that the search hides, from top to bottom.
    get marked() {
        return this._marked.size === 0 ? []
            : this._getClips().filter(({id}) => this._marked.has(id));
    }

    toggleMark() {
        const id = this.item?.clip?.id;
        if (!id)
            return;
        if (!this._marked.delete(id))
            this._marked.add(id);
        this._onMarked();
    }

    // Marks the next row as well, or takes back the last one when it goes back.
    extendMarks(step) {
        const id = this.item?.clip?.id;
        const next = this.items[this.selected + step]?.clip?.id;
        if (!id)
            return;
        if (next && this._marked.has(id) && this._marked.has(next))
            this._marked.delete(id);
        else
            [id, next].filter(other => other).forEach(other => this._marked.add(other));
        if (next)
            this.select(this.selected + step);
        this._onMarked();
    }

    clearMarks() {
        if (this._marked.size === 0)
            return;
        this._marked.clear();
        this._onMarked();
    }

    _onMarked() {
        this._view.builtLines.forEach(built => this._syncNumber(built));
        this._onSelect(this._selectedCell?.accessible_name ?? '');
    }

    _syncNumber(built) {
        built.setNumber?.(built.first, this._marked.has(this.items[built.first]?.clip?.id));
    }

    // Whether the selected row leaves out part of its clip.
    get isCut() {
        return !showsWholeClip(this._selectedCell, this.item);
    }

    // Where the middle of the selected row is on the stage when scrolling ends.
    get selectedY() {
        return this._view.getMiddle(this._lineOfItem[this.selected]);
    }

    // The actor of an item, when it is in view or close to it.
    getCell(index) {
        const built = this._view.get(this._lineOfItem[index]);
        return built?.cells[index - built.first];
    }

    // Selects the clip with the given id, or else the item at `fallback`. With
    // `inPlace`, clips that were in the list before move to their new places.
    setItems(items, {query = '', selectedId = null, fallback = 0, inPlace = false} = {}) {
        const {scale_factor: scale} = St.ThemeContext.get_for_stage(global.stage);
        this._view.setSize(this._width * scale, this._height * scale);
        this._measureHeights(scale);
        this.items = items;
        this._options.query = query;
        this._lines = this._splitIntoLines(items);
        this._lineOfItem = [];
        this._lines.forEach(({first, items: inLine}, number) => {
            inLine.forEach((_item, column) => (this._lineOfItem[first + column] = number));
        });
        this._view.setLines(this._lines, inPlace);

        const index = selectedId ? items.findIndex(({clip}) => clip?.id === selectedId) : -1;
        const target = index < 0 ? Math.min(fallback, items.length - 1) : index;
        if (target <= 0)
            this._view.rewind();
        this.select(target, false);
        this._view.hideSpare();
    }

    select(index, animate = true) {
        this.selected = index;
        this._markSelected(null);
        if (index >= 0) {
            this._view.reveal(this._lineOfItem[index], animate);
            this._markSelected(this.getCell(index));
        }
        this._onSelect(this._selectedCell?.accessible_name ?? '');
    }

    moveLines(step) {
        if (this.selected < 0)
            return;

        const number = this._lineOfItem[this.selected];
        const column = this.selected - this._lines[number].first;
        // Headings are lines too, but nothing in them can be selected.
        const lines = this._lines.filter(({items}) => items.length > 0);
        const current = lines.indexOf(this._lines[number]);
        const target = Math.max(0, Math.min(current + step, lines.length - 1));
        const {first, items} = lines[target];
        if (target !== current)
            this.select(first + Math.min(column, items.length - 1));
    }

    moveInGrid(step) {
        if (this.items[this.selected + step]?.type === 'emoji')
            this.select(this.selected + step);
    }

    // Shows that other results have come from one side.
    slideIn(direction) {
        const isMoving = this.actor.get_transition('translation-x') !== null;
        if (!isMoving)
            this.actor.set({opacity: 100, translation_x: direction * sliding(SLIDE_DISTANCE)});
        this.actor.ease({opacity: 255, translation_x: 0, ...SOFTLY});
    }

    // Rows always show their number, but it would clutter the emoji.
    showBadges(visible) {
        this._view.builtLines.forEach(({badges}) =>
            badges.forEach(badge => (badge.visible = visible)));
    }

    get isAtLineStart() {
        return this._lines[this._lineOfItem[this.selected]].first === this.selected;
    }

    get isAtLineEnd() {
        const line = this._lines[this._lineOfItem[this.selected] + 1];
        return (line?.first ?? this.items.length) === this.selected + 1;
    }

    // Heights depend on the theme and the size of text, and are measured again
    // when one of them has changed.
    _measureHeights(scale) {
        const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
        const font = this.actor.get_theme_node().get_font().to_string();
        const {compact} = this._options;
        const old = this._heights;
        if (old.theme === theme && old.font === font && old.compact === compact && old.scale === scale)
            return;
        // Nothing has a style, and so a height, while the list is hidden.
        this.actor.show();
        this._heights = {
            theme,
            font,
            compact,
            scale,
            row: this._view.measure(createSample(this._options)),
            heading: this._view.measure(createHeading(_('Emoji'))),
            emoji: EMOJI_SIZE * scale,
        };
    }

    // Returns [{first, items, height}], `first` being the index of the first item.
    // A heading is a line with a `heading` and without items.
    _splitIntoLines(items) {
        const lines = [];
        items.forEach((item, index) => {
            const isEmoji = item.type === 'emoji';
            const above = items[index - 1];
            if (above && isEmoji !== (above.type === 'emoji')) {
                // Rows tell what they are themselves, so a heading is only
                // needed where they meet the emoji.
                const heading = {
                    emoji: _('Emoji'), clip: _('Clipboard'), quill: _('Quill'),
                }[item.type];
                if (heading)
                    lines.push({heading, first: index, items: [], height: this._heights.heading});
            }
            const line = lines.at(-1);
            if (isEmoji && above?.type === 'emoji' && line.items.length < this._columns) {
                line.items.push(item);
            } else {
                lines.push({
                    first: index,
                    items: [item],
                    height: this._heights[isEmoji ? 'emoji' : 'row'],
                });
            }
        });
        return lines;
    }

    _createLine(line) {
        if (line.heading)
            return {actor: createHeading(line.heading), cells: [], badges: []};

        const built = createLine(line, this._options);
        built.cells.forEach((cell, column) => {
            // Follow motion instead of hover, so that a pointer that rests where
            // the popup opens or scrolls does not take over the selection.
            cell.connect('motion-event', () => {
                if (built.first + column !== this.selected)
                    this._selectInPlace(built.first + column);
                return Clutter.EVENT_PROPAGATE;
            });
            cell.connect('clicked', (_cell, button) => {
                const [, , modifiers] = global.get_pointer();
                this._selectInPlace(built.first + column);
                this._onClick(button, {
                    shift: (modifiers & Clutter.ModifierType.SHIFT_MASK) !== 0,
                    ctrl: (modifiers & Clutter.ModifierType.CONTROL_MASK) !== 0,
                });
            });
        });
        return built;
    }

    // Lines are used again for other places in the list.
    _onPlaced(built, {first, items}) {
        built.first = first;
        this._syncNumber(built);
        const column = this.selected - first;
        if (column >= 0 && column < items.length)
            this._markSelected(built.cells[column]);
        else
            built.cells.forEach(cell => cell.remove_style_pseudo_class('selected'));
    }

    // Without scrolling, as the pointer is there.
    _selectInPlace(index) {
        this.selected = index;
        this._view.keep(this._lineOfItem[index]);
        this._markSelected(this.getCell(index));
        this._onSelect(this._selectedCell.accessible_name);
    }

    _markSelected(cell) {
        if (this._selectedCell && this._selectedCell !== cell) {
            this._selectedCell.remove_style_pseudo_class('selected');
            this._selectedCell.remove_accessible_state(Atk.StateType.SELECTED);
        }
        this._selectedCell = cell;
        cell?.add_style_pseudo_class('selected');
        cell?.add_accessible_state(Atk.StateType.SELECTED);
    }
}
