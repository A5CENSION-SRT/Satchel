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

// As in stylesheet.css.
const EMOJI_SIZE = 39;
const OTHER_HEIGHT = 120;
const ROW_GAP = 4;
const COMPACT_ROW_GAP = 2;
const SLIDE_DISTANCE = 16;

// A list of rows and emoji with one selected item. Emoji share a line.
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
        // Ids of the clips to paste together, also of those that a search hides.
        this._marked = new Set();
        this._lastMarkedId = null;
    }

    configure({compact, width, height}) {
        this._options.compact = compact;
        this._columns = Math.floor(width / EMOJI_SIZE);
        this._options.cellWidth = Math.floor(width / this._columns);
        this._options.margin = (width - this._columns * this._options.cellWidth) / 2;
        this._width = width;
        this._height = height - OTHER_HEIGHT;
    }

    // Images are dropped, as they take much memory. Rows are kept for the next time.
    release() {
        this._markSelected(null);
        this.showBadges(false);
        this._view.destroyLines(({hasImage}) => hasImage);
    }

    tidy() {
        this._view.tidy();
    }

    get item() {
        return this.items[this.selected] ?? null;
    }

    // From top to bottom.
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
        this._lastMarkedId = id;
        this._onMarked();
    }

    // Marks all rows from the one that was marked last to the selected one.
    markRange() {
        const from = this.items.findIndex(({clip}) => clip?.id === this._lastMarkedId);
        if (from < 0) {
            this.toggleMark();
            return;
        }
        const [first, last] = [from, this.selected].sort((a, b) => a - b);
        for (const {clip} of this.items.slice(first, last + 1)) {
            if (clip)
                this._marked.add(clip.id);
        }
        this._onMarked();
    }

    // Marks the next row as well, or takes back the last mark when going back.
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
        this._lastMarkedId = null;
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

    get isCut() {
        return !showsWholeClip(this._selectedCell, this.item);
    }

    // On the stage, once scrolling has ended.
    get selectedY() {
        return this._view.getMiddle(this._lineOfItem[this.selected]);
    }

    getCell(index) {
        const built = this._view.get(this._lineOfItem[index]);
        return built?.cells[index - built.first];
    }

    // Selects the clip with the given id, or the item at `fallback`. With `inPlace`,
    // clips that were listed before slide to their new places.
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

    select(index, shouldAnimate = true) {
        this.selected = index;
        this._markSelected(null);
        if (index >= 0) {
            this._view.reveal(this._lineOfItem[index], shouldAnimate);
            this._markSelected(this.getCell(index));
        }
        this._onSelect(this._selectedCell?.accessible_name ?? '');
    }

    moveLines(step) {
        if (this.selected < 0)
            return;

        const number = this._lineOfItem[this.selected];
        const column = this.selected - this._lines[number].first;
        // Headings are lines without items.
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

    slideIn(direction) {
        const isMoving = this.actor.get_transition('translation-x') !== null;
        if (!isMoving)
            this.actor.set({opacity: 100, translation_x: direction * sliding(SLIDE_DISTANCE)});
        this.actor.ease({opacity: 255, translation_x: 0, ...SOFTLY});
    }

    showBadges(isVisible) {
        this._view.builtLines.forEach(({badges}) =>
            badges.forEach(badge => (badge.visible = isVisible)));
    }

    get isAtLineStart() {
        return this._lines[this._lineOfItem[this.selected]].first === this.selected;
    }

    get isAtLineEnd() {
        const line = this._lines[this._lineOfItem[this.selected] + 1];
        return (line?.first ?? this.items.length) === this.selected + 1;
    }

    // Heights depend on the theme and the font.
    _measureHeights(scale) {
        const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
        const font = this.actor.get_theme_node().get_font().to_string();
        const {compact} = this._options;
        const previous = this._heights;
        if (previous.theme === theme && previous.font === font &&
            previous.compact === compact && previous.scale === scale)
            return;
        // A hidden list has no style, and so no height.
        this.actor.show();
        const gap = (compact ? COMPACT_ROW_GAP : ROW_GAP) * scale;
        this._heights = {
            theme,
            font,
            compact,
            scale,
            gap,
            row: this._view.measure(createSample(this._options)) + gap,
            heading: this._view.measure(createHeading(_('Emoji'))),
            emoji: EMOJI_SIZE * scale,
        };
    }

    // Returns [{first, items, height, gap}], or {heading} in place of items for a heading.
    _splitIntoLines(items) {
        const lines = [];
        items.forEach((item, index) => {
            const isEmoji = item.type === 'emoji';
            const above = items[index - 1];
            if (above && isEmoji !== (above.type === 'emoji')) {
                // Only the emoji need a heading; rows say what they are.
                const heading = {
                    emoji: _('Emoji'), clip: _('Clipboard'), quill: _('Quill'),
                }[item.type];
                if (heading) {
                    const {heading: height} = this._heights;
                    lines.push({heading, first: index, items: [], height, gap: 0});
                }
            }
            const line = lines.at(-1);
            if (isEmoji && above?.type === 'emoji' && line.items.length < this._columns) {
                line.items.push(item);
            } else {
                lines.push({
                    first: index,
                    items: [item],
                    height: this._heights[isEmoji ? 'emoji' : 'row'],
                    gap: isEmoji ? 0 : this._heights.gap,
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
            // Not hover: a pointer at rest must not take over the selection.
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

    _onPlaced(built, {first, items}) {
        built.first = first;
        this._syncNumber(built);
        const column = this.selected - first;
        if (column >= 0 && column < items.length)
            this._markSelected(built.cells[column]);
        else
            built.cells.forEach(cell => cell.remove_style_pseudo_class('selected'));
    }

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
