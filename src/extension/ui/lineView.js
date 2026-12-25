// SPDX-License-Identifier: GPL-3.0-or-later

import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {SCROLLING, SOFTLY, moving} from '../platform/motion.js';

// Lines that are kept above and below those in view.
const MARGIN = 2;
// As in stylesheet.css, where the edges fade out.
const FADE = 16;

// A scrolling column in which only the lines in view exist, however many there
// are. Their heights are known, so every line has its place from the start.
//
// `create(line)` returns an object with the `actor` of a line. `getSignature(line)`
// returns a string: a line that exists is used again for one with the same
// signature. `onPlaced(built, line)` follows in both cases. `getKey(line)` says
// which line of the contents before it is, if any.
export class LineView {
    constructor({create, getSignature, getKey, onPlaced}) {
        this._create = create;
        this._getSignature = getSignature;
        this._getKey = getKey;
        this._onPlaced = onPlaced;
        this._lines = [];
        this._tops = [0];
        // Line number -> what create() returned.
        this._built = new Map();
        // Signature -> lines of the contents before, until they are used again.
        this._spare = new Map();
        // Key -> where a line was before, while lines move to new places.
        this._oldTops = new Map();
        // Only lines in view are built at first, the margin follows in tidy().
        this._margin = 0;
        // This line exists even when it is out of view.
        this._kept = -1;

        this._canvas = new St.Widget({layout_manager: new Clutter.FixedLayout()});
        const box = new St.BoxLayout();
        box.add_child(this._canvas);
        this.actor = new St.ScrollView({
            style_class: 'satchel-list',
            child: box,
            hscrollbar_policy: St.PolicyType.NEVER,
            overlay_scrollbars: true,
            x_expand: true,
            y_expand: true,
        });
        this._adjustment = this.actor.vadjustment;
        this._adjustment.connect('notify::value', () => this._build());
    }

    // The width of a line and the most height there can be, in stage pixels.
    setSize(width, height) {
        this._width = width;
        this._height = height;
    }

    // Lines are objects with a `height`. To be followed by reveal(), which builds
    // what is in view. With `moves`, lines slide there from where they were.
    setLines(lines, moves = false) {
        this._destroySpare();
        this._margin = 0;
        this._oldTops.clear();
        if (moves) {
            this._lines.forEach((line, number) =>
                this._oldTops.set(this._getKey(line), this._tops[number]));
            // Some can still be on their way.
            for (const [number, {actor}] of this._built) {
                this._oldTops.set(this._getKey(this._lines[number]), actor.y + actor.translation_y);
            }
        }
        for (const built of this._built.values()) {
            const same = this._spare.get(built.signature);
            if (same)
                same.push(built);
            else
                this._spare.set(built.signature, [built]);
        }
        this._built.clear();

        this._lines = lines;
        this._tops = [0];
        for (const {height} of lines)
            this._tops.push(this._tops.at(-1) + height);
        const total = this._tops.at(-1);
        this._canvas.set_size(this._width, total);
        // An actor with a fixed size only passes on its first change in a frame.
        this._canvas.get_parent().queue_relayout();
        // Otherwise the last contents would limit where this one can scroll to.
        this._adjustment.remove_transition('value');
        this._adjustment.upper = Math.max(total, this._page);
    }

    // Makes sure that a line exists and can be seen.
    reveal(number, animate) {
        this._kept = number;
        if (animate)
            this._margin = MARGIN;
        const goal = this._findGoal(number);
        if (goal !== this._goal && animate)
            this._adjustment.ease(goal, moving(SCROLLING));
        else if (goal !== this._goal)
            this._adjustment.value = goal;
        // Lines at the goal have to be there for the first frame.
        this._build();
    }

    // Makes a line stay when it is scrolled out of view.
    keep(number) {
        this._kept = number;
    }

    // What create() returned for a line, if it exists.
    get(number) {
        return this._built.get(number);
    }

    get builtLines() {
        return [...this._built.values()];
    }

    // Takes away the lines that were not used again. Destroying them is slow, so
    // that waits for tidy() or the next change.
    hideSpare() {
        for (const same of this._spare.values())
            same.forEach(({actor}) => actor.hide());
        // Lines that come into view later are where they belong.
        this._oldTops.clear();
    }

    // Finishes what can wait until the lines are on the screen.
    tidy() {
        this._destroySpare();
        this._margin = MARGIN;
        this._build();
    }

    _destroySpare() {
        for (const same of this._spare.values())
            same.forEach(({actor}) => actor.destroy());
        this._spare.clear();
    }

    // Destroys the lines for which `matches` is true, until they are needed again.
    destroyLines(matches) {
        for (const [number, built] of this._built) {
            if (matches(built)) {
                built.actor.destroy();
                this._built.delete(number);
            }
        }
    }

    // Goes to the start at once.
    rewind() {
        this._adjustment.remove_transition('value');
        this._adjustment.value = 0;
    }

    // The middle of a line on the stage, once scrolling has ended.
    getMiddle(number) {
        const [, y] = this.actor.get_transformed_position();
        return y - this._goal + (this._tops[number] + this._tops[number + 1]) / 2;
    }

    // Measures an actor as it would be in here.
    measure(actor) {
        this._canvas.add_child(actor);
        const [, height] = actor.get_preferred_height(-1);
        actor.destroy();
        return Math.ceil(height);
    }

    get _page() {
        return Math.min(this._adjustment.page_size || this._height, this._height);
    }

    // Where scrolling is going to end.
    get _goal() {
        const transition = this._adjustment.get_transition('value');
        return transition ? transition.interval.peek_final_value() : this._adjustment.value;
    }

    _findGoal(number) {
        const fade = FADE * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const top = this._tops[number] - fade;
        const bottom = this._tops[number + 1] + fade;
        const last = Math.max(0, this._tops.at(-1) - this._page);
        const goal = Math.min(this._goal, last);
        return Math.max(0, Math.min(Math.max(goal, bottom - this._page), top, last));
    }

    // Creates the lines around the view and destroys all others.
    _build() {
        const {value} = this._adjustment;
        const wanted = new Set();
        if (this._lines[this._kept])
            wanted.add(this._kept);
        for (const start of new Set([value, this._goal])) {
            const first = Math.max(0, this._findLine(start) - this._margin);
            const last = Math.min(this._lines.length - 1,
                this._findLine(start + this._height) + this._margin);
            for (let number = first; number <= last; number++)
                wanted.add(number);
        }

        for (const [number, {actor}] of this._built) {
            if (!wanted.has(number)) {
                actor.destroy();
                this._built.delete(number);
            }
        }
        for (const number of wanted) {
            if (!this._built.has(number))
                this._place(number);
        }
    }

    _place(number) {
        const line = this._lines[number];
        const signature = this._getSignature(line);
        let built = this._spare.get(signature)?.pop();
        if (!built) {
            built = this._create(line);
            built.signature = signature;
            this._canvas.add_child(built.actor);
        }
        const top = this._tops[number];
        // It can come from the spare ones, which are hidden.
        built.actor.show();
        built.actor.set_position(0, top);
        built.actor.set_size(this._width, line.height);
        this._moveFrom(this._oldTops.get(this._getKey(line)), built.actor, top);
        this._built.set(number, built);
        this._onPlaced(built, line);
    }

    // Lets a line slide from its old place, or fade in when it is new among others
    // that do so.
    _moveFrom(oldTop, actor, top) {
        const isMoving = this._oldTops.size > 0;
        actor.remove_transition('translation-y');
        actor.translation_y = (oldTop ?? top) - top;
        if (actor.translation_y !== 0)
            actor.ease({translation_y: 0, ...moving(SOFTLY)});

        if (isMoving && oldTop === undefined) {
            actor.opacity = 0;
            actor.ease({opacity: 255, ...SOFTLY});
        } else if (!isMoving) {
            actor.remove_transition('opacity');
            actor.opacity = 255;
        }
    }

    // The number of the line at a height, by halving.
    _findLine(y) {
        let low = 0;
        let high = this._lines.length;
        while (high - low > 1) {
            const middle = (low + high) >> 1;
            if (this._tops[middle] <= y)
                low = middle;
            else
                high = middle;
        }
        return low;
    }
}
