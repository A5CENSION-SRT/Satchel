// SPDX-License-Identifier: GPL-3.0-or-later
//
// The actors shown in the popup's list. They only display; the popup handles
// selection, clicks and keys.

import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {gettext as _, ngettext} from 'resource:///org/gnome/shell/extensions/extension.js';

import {parseColor} from '../lib/actions.js';

// Clips can be megabytes long, and laying out that much text blocks the Shell.
const PREVIEW_LENGTH = 300;
const THUMBNAIL_WIDTH = 80;
const THUMBNAIL_HEIGHT = 48;
const DIM_OPACITY = 170;

const KIND_ICONS = {
    text: 'text-x-generic-symbolic',
    link: 'web-browser-symbolic',
    email: 'mail-unread-symbolic',
    phone: 'call-start-symbolic',
    color: 'color-select-symbolic',
    image: 'image-x-generic-symbolic',
    files: 'folder-symbolic',
};

function previewLines(text) {
    return text.trimStart().slice(0, PREVIEW_LENGTH)
        .split('\n')
        .map(line => line.replace(/\s+/g, ' ').trim())
        .filter(line => line);
}

// Returns the main line and the dimmed second line for a clip.
export function describeClip(clip) {
    if (clip.kind === 'image') {
        const format = clip.formats.find(({mime}) => mime.startsWith('image/'));
        if (!format)
            return [_('Image'), ''];
        const type = format.mime.slice('image/'.length).split('+')[0].toUpperCase();
        return [_('Image'), `${type}, ${GLib.format_size(format.size)}`];
    }

    if (clip.kind === 'files') {
        const paths = clip.text.split('\n').filter(path => path);
        const names = paths.slice(0, 5).map(path => GLib.path_get_basename(path)).join(', ');
        if (paths.length === 1)
            return [names, GLib.path_get_dirname(paths[0])];
        return [ngettext('%d file', '%d files', paths.length).format(paths.length), names];
    }

    const [first = _('Blank text'), second = ''] = previewLines(clip.text);
    return [first, second];
}

function createThumbnail(path) {
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const image = St.TextureCache.get_default().load_file_async(
        Gio.File.new_for_path(path),
        THUMBNAIL_WIDTH * scale, THUMBNAIL_HEIGHT * scale,
        scale, global.stage.get_resource_scale());
    image.set({
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
    });
    return new St.Bin({
        style_class: 'satchel-thumbnail',
        child: image,
        y_align: Clutter.ActorAlign.CENTER,
    });
}

function createIcon(iconName) {
    return new St.Icon({
        style_class: 'satchel-row-icon',
        icon_name: iconName,
        opacity: DIM_OPACITY,
        y_align: Clutter.ActorAlign.CENTER,
    });
}

function createClipIcon(clip, store) {
    if (clip.kind === 'image') {
        const path = store.blobPath(clip.id, 'image/');
        if (path)
            return createThumbnail(path);
    }

    const color = clip.kind === 'color' ? parseColor(clip.text) : null;
    if (color) {
        return new St.Widget({
            style_class: 'satchel-swatch',
            style: `background-color: ${color};`,
            y_align: Clutter.ActorAlign.CENTER,
        });
    }

    return createIcon(KIND_ICONS[clip.kind]);
}

function createLabel(text, styleClass) {
    const label = new St.Label({text, style_class: styleClass});
    label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return label;
}

// Dimmed by opacity, which suits every theme's text colour.
function createDimLabel(text) {
    const label = createLabel(text, 'satchel-subtitle');
    label.opacity = DIM_OPACITY;
    return label;
}

function createRow(name, ...children) {
    const box = new St.BoxLayout({style_class: 'satchel-row-box', x_expand: true});
    for (const child of children)
        box.add_child(child);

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

function createClipRow({type, clip}, store) {
    let [title, subtitle] = describeClip(clip);
    if (type === 'quill')
        [title, subtitle] = [clip.tag, title];

    const labels = new St.BoxLayout({
        orientation: Clutter.Orientation.VERTICAL,
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    labels.add_child(createLabel(title, type === 'quill' ? 'satchel-quill-name' : ''));
    if (subtitle)
        labels.add_child(createDimLabel(subtitle));

    const children = [createClipIcon(clip, store), labels];
    if (clip.tag && type !== 'quill') {
        const tag = createLabel(clip.tag, 'satchel-tag');
        tag.y_align = Clutter.ActorAlign.CENTER;
        children.push(tag);
    }
    if (clip.pinned) {
        children.push(new St.Icon({
            style_class: 'satchel-pin',
            icon_name: 'view-pin-symbolic',
            opacity: DIM_OPACITY,
            y_align: Clutter.ActorAlign.CENTER,
        }));
    }

    const name = [title, subtitle, clip.pinned ? _('Pinned') : ''];
    return createRow(name.filter(part => part).join(', '), ...children);
}

function createActionRow({action}) {
    const label = createLabel(action.label, '');
    label.set({x_expand: true, y_align: Clutter.ActorAlign.CENTER});
    const shortcut = createDimLabel(action.shortcut ?? '');
    shortcut.y_align = Clutter.ActorAlign.CENTER;
    return createRow(action.label, createIcon(action.icon), label, shortcut);
}

function createEmojiCell({emoji}) {
    return new St.Button({
        style_class: 'popup-menu-item satchel-emoji',
        label: emoji.c,
        track_hover: false,
        accessible_name: emoji.n,
        accessible_role: Atk.Role.LIST_ITEM,
    });
}

// Builds one line of the list. Returns its actor and one actor per item.
export function createLine(items, store) {
    if (items[0].type === 'emoji') {
        const line = new St.BoxLayout();
        const cells = items.map(createEmojiCell);
        cells.forEach(cell => line.add_child(cell));
        return {line, cells};
    }

    const row = items[0].type === 'action'
        ? createActionRow(items[0]) : createClipRow(items[0], store);
    return {line: row, cells: [row]};
}
