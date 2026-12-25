// SPDX-License-Identifier: GPL-3.0-or-later

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as DateUtils from 'resource:///org/gnome/shell/misc/dateUtils.js';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {formatName, kindName, measure} from './details.js';
import {fitImage} from './images.js';
import {createDimLabel, createLabel, setHighlightedText} from './labels.js';
import {RoundedImage} from './roundedImage.js';

// Long texts are laid out in parts while they are scrolled. One part fills the
// card and is quick enough to follow the selection in every frame.
const CHUNK = 1500;
// A line longer than this takes the full width in any case. Measuring how wide it
// would be on its own takes longer than laying it out.
const LONG_LINE = 120;
// The part of the height an image may take, so that the lines below it fit.
const IMAGE_SHARE = 0.6;

// What the card beside the popup shows: the text or image of the selected item,
// with a line about it, or all that is known about it.
export class Preview {
    constructor({images}) {
        this._images = images;
        this._item = null;
        this._text = '';
        this._position = 0;
        this._query = '';

        this.actor = new St.BoxLayout({
            style_class: 'satchel-card',
            orientation: Clutter.Orientation.VERTICAL,
        });

        this._chunks = new St.BoxLayout({
            style_class: 'satchel-chunks',
            orientation: Clutter.Orientation.VERTICAL,
        });
        this._scroll = new St.ScrollView({
            style_class: 'satchel-card-text',
            child: this._chunks,
            hscrollbar_policy: St.PolicyType.NEVER,
            overlay_scrollbars: true,
            y_expand: true,
        });
        this._scroll.vadjustment.connect('notify::value', ({value, upper, page_size: page}) => {
            if (value + 2 * page > upper)
                this._addChunk();
        });
        this._firstChunk = this._createChunk();
        this._chunks.add_child(this._firstChunk);
        this.actor.add_child(this._scroll);

        this._picture = new Clutter.Actor();
        this._frame = this._addCentred(new St.Bin({
            style_class: 'satchel-picture',
            child: this._picture,
        }));
        this._glyph = this._addCentred(new St.Label({style_class: 'satchel-glyph'}));

        this._line = createDimLabel('', 'satchel-card-line');
        this.actor.add_child(this._line);

        this._factBox = new St.BoxLayout({
            style_class: 'satchel-facts',
            orientation: Clutter.Orientation.VERTICAL,
        });
        this._facts = new Map([
            ['name', _('Name')],
            ['kind', _('Kind')],
            ['size', _('Size')],
            ['formats', _('Formats')],
            ['app', _('Copied from')],
            ['created', _('Copied')],
            ['used', _('Last used')],
        ].map(([id, name]) => [id, this._addFact(name)]));
        this.actor.add_child(this._factBox);
    }

    // The most room there is within the card, and beside it for the scroll bar, in
    // pixels of the stage. `radius` is that of the corners of an image.
    setLimits({width, height, lane, radius}) {
        const {scale_factor: scale} = St.ThemeContext.get_for_stage(global.stage);
        this._maxWidth = width;
        this._maxHeight = height;
        this._lane = lane;
        this._radius = radius;
        this.actor.style = `max-width: ${(width + lane) / scale}px; max-height: ${height / scale}px;`;
    }

    // A scroll view leaves out the width of its bar when it tells its height, so a
    // text needs that much more room or it is taken to wrap. One pixel is for
    // rounding.
    get spareWidth() {
        return this._scroll.visible ? this._lane + 1 : 0;
    }

    // With `details`, everything known about the item is listed.
    show(item, query, details) {
        const {clip, emoji} = item;
        this._item = item;
        this._query = query;
        this._scroll.visible = Boolean(clip) && clip.kind !== 'image';
        this._frame.visible = clip?.kind === 'image';
        this._glyph.visible = Boolean(emoji);

        if (emoji)
            this._glyph.text = emoji.c;
        else if (clip.kind === 'image')
            this._showImage(item);
        else
            this._showText(clip.text);

        this._line.visible = !details;
        this._factBox.visible = details;
        if (details)
            this._setFacts(emoji ? {name: emoji.n} : this._describe(clip));
        else
            this._line.text = this._summarise(clip);
    }

    clear() {
        this._item = null;
        this._picture.content = null;
        this._showText('');
    }

    scrollPages(pages) {
        const {vadjustment} = this._scroll;
        vadjustment.value += pages * vadjustment.page_size * 0.9;
    }

    _addCentred(actor) {
        actor.set({
            visible: false,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.actor.add_child(actor);
        return actor;
    }

    _summarise(clip) {
        // "2 files" says what they are already.
        const kind = clip.kind === 'files' ? '' : kindName(clip);
        return [kind, ...measure(clip), clip.app].filter(part => part).join(', ');
    }

    _addFact(name) {
        const line = new St.BoxLayout();
        line.add_child(createDimLabel(name, 'satchel-fact-name'));
        const value = createLabel('');
        line.add_child(value);
        this._factBox.add_child(line);
        return {line, value};
    }

    _setFacts(facts) {
        for (const [id, {line, value}] of this._facts) {
            line.visible = Boolean(facts[id]);
            value.text = facts[id] ?? '';
        }
    }

    _describe(clip) {
        const formats = clip.formats.map(({mime}) => formatName(mime));
        if (clip.text && clip.kind !== 'files')
            formats.unshift(_('Plain text'));
        const formatDate = time => time ? DateUtils.formatTime(new Date(time)) : '';
        return {
            name: clip.tag,
            kind: kindName(clip),
            size: measure(clip).join(', '),
            formats: [...new Set(formats)].join(', '),
            app: clip.app,
            created: formatDate(clip.created),
            used: formatDate(clip.used),
        };
    }

    // Text

    _createChunk() {
        const label = new St.Label({x_expand: true});
        label.clutter_text.set({
            line_wrap: true,
            line_wrap_mode: Pango.WrapMode.WORD_CHAR,
            ellipsize: Pango.EllipsizeMode.NONE,
        });
        return label;
    }

    _showText(text) {
        // No more text must be added while the old one is taken away.
        this._text = '';
        this._scroll.vadjustment.value = 0;
        for (const chunk of this._chunks.get_children().slice(1))
            chunk.destroy();

        this._text = text;
        this._position = 0;
        const chunk = this._takeChunk();
        setHighlightedText(this._firstChunk, chunk, this._query);
        if (chunk.split('\n').some(line => line.length > LONG_LINE))
            this._firstChunk.natural_width = this._maxWidth;
        else
            this._firstChunk.natural_width_set = false;
    }

    _addChunk() {
        if (this._position >= this._text.length)
            return;
        const label = this._createChunk();
        setHighlightedText(label, this._takeChunk(), this._query);
        this._chunks.add_child(label);
    }

    // Ends at a line or word where possible, as the next part starts a line.
    _takeChunk() {
        const chunk = this._text.slice(this._position, this._position + CHUNK);
        this._position += chunk.length;
        if (this._position === this._text.length)
            return chunk.trimEnd();

        const end = [chunk.lastIndexOf('\n'), chunk.lastIndexOf(' ')]
            .find(index => index > CHUNK * 0.75);
        if (end) {
            this._position -= chunk.length - end - 1;
            return chunk.slice(0, end);
        }
        // Keep the two halves of an emoji together.
        if (/[\ud800-\udbff]$/.test(chunk)) {
            this._position--;
            return chunk.slice(0, -1);
        }
        return chunk;
    }

    // Until the image is loaded, its place is kept free in its own proportions.
    _showImage(item) {
        this._picture.set_size(
            ...fitImage(item.clip, this._maxWidth, this._maxHeight * IMAGE_SHARE));
        this._picture.content = null;
        this._frame.add_style_class_name('satchel-loading');
        this._images.load(item.clip, image => {
            if (this._item !== item)
                return;
            this._picture.content = new RoundedImage(image, this._radius);
            this._frame.remove_style_class_name('satchel-loading');
        });
    }
}
