// SPDX-License-Identifier: GPL-3.0-or-later
//
// The actors shown in the popup's list. They only display; the popup handles
// selection, clicks and keys.

import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {parseColor} from '../lib/actions.js';
import {clipDetails, clipTitle, kindIcon, kindName} from './details.js';
import {DIM_OPACITY, createDimLabel, createLabel} from './labels.js';
import {RoundedImage} from './roundedImage.js';

// Alt+1 to Alt+9 choose one of the first results.
const NUMBERED = 9;
// The size of the icon column in stylesheet.css.
const THUMBNAIL_SIZE = 32;
const COMPACT_THUMBNAIL_SIZE = 24;
const THUMBNAIL_RADIUS = 6;

// Shows the middle of the image as a square.
function createThumbnail(clip, images, size) {
    const {scale_factor: scale} = St.ThemeContext.get_for_stage(global.stage);
    const picture = new Clutter.Actor({x_expand: true, y_expand: true});
    const frame = new St.Bin({
        style_class: 'satchel-thumbnail satchel-loading',
        style: `width: ${size}px; height: ${size}px;`,
        child: picture,
    });
    let isAlive = true;
    picture.connect('destroy', () => (isAlive = false));
    images.load(clip, image => {
        if (isAlive) {
            picture.content = new RoundedImage(image, THUMBNAIL_RADIUS * scale);
            frame.remove_style_class_name('satchel-loading');
        }
    });
    return frame;
}

function createIcon(iconName) {
    return new St.Icon({
        style_class: 'satchel-row-icon',
        icon_name: iconName,
        opacity: DIM_OPACITY,
    });
}

function createClipIcon(clip, {images, compact}) {
    if (clip.kind === 'image')
        return createThumbnail(clip, images, compact ? COMPACT_THUMBNAIL_SIZE : THUMBNAIL_SIZE);

    const color = clip.kind === 'color' ? parseColor(clip.text) : null;
    if (color) {
        return new St.Widget({
            style_class: 'satchel-swatch',
            style: `background-color: ${color};`,
        });
    }
    return createIcon(kindIcon(clip));
}

// Every row has the same columns: icon, text, and small things on the right.
function createRow(name, icon, text, ...extras) {
    icon.set({x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
    text.set({x_expand: true, y_align: Clutter.ActorAlign.CENTER});

    const box = new St.BoxLayout({style_class: 'satchel-row-box', x_expand: true});
    box.add_child(new St.Bin({style_class: 'satchel-icon-column', child: icon}));
    box.add_child(text);
    for (const extra of extras) {
        extra.y_align = Clutter.ActorAlign.CENTER;
        box.add_child(extra);
    }

    return new St.Button({
        style_class: 'popup-menu-item satchel-row',
        child: box,
        x_expand: true,
        track_hover: false,
        button_mask: St.ButtonMask.ONE | St.ButtonMask.THREE,
        accessible_name: name,
        accessible_role: Atk.Role.LIST_ITEM,
    });
}

function createClipRow({type, clip}, options) {
    const {query, compact} = options;
    const isQuill = type === 'quill';
    const title = isQuill ? clip.tag : clipTitle(clip);
    const details = isQuill ? clipTitle(clip) : clipDetails(clip);

    const labels = new St.BoxLayout({
        style_class: 'satchel-row-text',
        // In compact rows, a Quill entry has its value beside the name.
        orientation: compact ? Clutter.Orientation.HORIZONTAL : Clutter.Orientation.VERTICAL,
    });
    labels.add_child(createLabel(title, isQuill ? 'satchel-quill-name' : '', query));
    if (isQuill || !compact)
        labels.add_child(createDimLabel(details, 'satchel-small', isQuill ? query : ''));

    const extras = [];
    if (isQuill) {
        extras.push(createDimLabel(kindName(clip), 'satchel-small'));
    } else {
        if (clip.tag)
            extras.push(createLabel(clip.tag, 'satchel-tag', query));
        if (clip.pinned) {
            extras.push(new St.Icon({
                style_class: 'satchel-pin',
                icon_name: 'view-pin-symbolic',
                opacity: DIM_OPACITY,
            }));
        }
    }
    const number = createDimLabel('', 'satchel-number');
    extras.push(number);

    const name = [title, details, isQuill ? kindName(clip) : clip.tag, clip.pinned ? _('Pinned') : ''];
    const row = createRow(name.filter(part => part).join(', '),
        createClipIcon(clip, options), labels, ...extras);
    return {
        row,
        setNumber: (index, isMarked) => {
            number.text = isMarked ? '✓' : index < NUMBERED ? `${index + 1}` : '';
            if (isMarked)
                row.add_style_class_name('satchel-marked');
            else
                row.remove_style_class_name('satchel-marked');
        },
    };
}

// Whether a row shows the whole clip, so that a preview would add nothing. Its
// width tells, as a new row has no layout yet that could say whether it was cut.
export function showsWholeClip(row, {type, clip}) {
    if (clip.kind === 'image' || clip.kind === 'files')
        return false;
    const [title, details] = row.child.get_child_at_index(1).get_children();
    const {clutter_text: text} = type === 'quill' ? details : title;
    return text.text === clip.text.trim() &&
        row.child.get_preferred_width(-1)[1] <= row.width - row.get_theme_node().get_horizontal_padding();
}

function createActionRow({action}) {
    return createRow(action.label, createIcon(action.icon), createLabel(action.label),
        createDimLabel(action.shortcut ?? '', 'satchel-small satchel-shortcut'));
}

function createEmojiCell({emoji}, cellWidth) {
    return new St.Button({
        style_class: 'popup-menu-item satchel-emoji',
        style: `width: ${cellWidth}px;`,
        label: emoji.c,
        track_hover: false,
        accessible_name: emoji.n,
        accessible_role: Atk.Role.LIST_ITEM,
    });
}

// The number in the corner of an emoji, shown while Alt is held.
function addBadge(cell, index) {
    const glyph = cell.label;
    const box = new St.Widget({layout_manager: new Clutter.BinLayout()});
    box.add_child(new St.Label({
        text: glyph,
        x_expand: true,
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
    }));
    const badge = new St.Label({
        style_class: 'satchel-badge',
        text: `${index + 1}`,
        visible: false,
        x_expand: true,
        y_expand: true,
        x_align: Clutter.ActorAlign.END,
        y_align: Clutter.ActorAlign.END,
    });
    box.add_child(badge);
    cell.child = box;
    return badge;
}

// Two lines with the same signature look the same, except for their numbers.
export function getSignature({first, items}, {query, compact, cellWidth, margin}) {
    const [{type, clip, action}] = items;
    if (type === 'emoji') {
        const numbers = first < NUMBERED ? first : '';
        return [type, cellWidth, margin, numbers, ...items.map(({emoji}) => emoji.c)].join(' ');
    }
    if (type === 'action')
        return [type, action.label, action.icon, action.shortcut].join('\n');
    return [
        type, clip.id, clip.hash, clip.tag, clip.pinned, clip.note, clipDetails(clip), query, compact,
    ].join('\n');
}

// Builds one line of the list. Returns its actor, one cell per item, the numbers
// that Alt shows, and for clips a function that sets the number of the row, or the
// check mark when it is one of several to paste.
export function createLine({first, items}, options) {
    const [item] = items;
    if (item.type === 'action') {
        const actor = createActionRow(item);
        return {actor, cells: [actor], badges: []};
    }
    if (item.type !== 'emoji') {
        const {row, setNumber} = createClipRow(item, options);
        const hasImage = item.clip.kind === 'image';
        return {actor: row, cells: [row], badges: [], setNumber, hasImage};
    }

    const actor = new St.BoxLayout({style: `padding: 0 ${options.margin}px;`});
    const cells = items.map(other => createEmojiCell(other, options.cellWidth));
    cells.forEach(cell => actor.add_child(cell));
    const badges = cells.slice(0, Math.max(0, NUMBERED - first))
        .map((cell, column) => addBadge(cell, first + column));
    return {actor, cells, badges};
}

// A row to measure, with plain letters: other scripts can be taller.
export function createSample(options) {
    const clip = {kind: 'text', text: 'Ag', tag: '', formats: [], used: Date.now()};
    return createClipRow({type: 'clip', clip}, options).row;
}

export function createHeading(text) {
    return createDimLabel(text, 'satchel-heading');
}
