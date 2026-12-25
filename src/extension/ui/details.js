// SPDX-License-Identifier: GPL-3.0-or-later
//
// The words and icons that describe a clip.

import GLib from 'gi://GLib';

import {gettext as _, ngettext} from 'resource:///org/gnome/shell/extensions/extension.js';

import {FILTERS} from '../lib/search.js';

// Clips can be megabytes long, and laying out that much text blocks the Shell.
const TITLE_LENGTH = 200;
// Counting lines takes several milliseconds in a longer text.
const MAX_COUNTED = 100000;

const MINUTE = 60 * 1000;

export function kindIcon(clip) {
    const id = clip.note ? 'note' : clip.kind.replace('files', 'file');
    return FILTERS.find(filter => filter.id === id)?.icon ?? 'text-x-generic-symbolic';
}

export function kindName(clip) {
    if (clip.note)
        return _('Note');

    switch (clip.kind) {
    case 'link':
        return _('Link');
    case 'email':
        return _('Email');
    case 'phone':
        return _('Phone number');
    case 'color':
        return _('Colour');
    case 'files':
        return _('Files');
    case 'image': {
        const format = imageFormat(clip);
        return format ? _('%s image').format(formatName(format.mime)) : _('Image');
    }
    default:
        return _('Text');
    }
}

// The size in the units that suit the clip.
export function measure(clip) {
    if (clip.kind === 'files') {
        const count = filePaths(clip).length;
        return [ngettext('%d file', '%d files', count).format(count)];
    }

    if (clip.kind === 'image') {
        const size = imageFormat(clip)?.size;
        return [
            clip.width && clip.height ? `${clip.width} × ${clip.height}` : '',
            size ? GLib.format_size(size) : '',
        ].filter(part => part);
    }

    const {text} = clip;
    const short = text.length <= MAX_COUNTED;
    const lines = short ? text.trimEnd().split('\n').length : 1;
    // An emoji takes two units of a JavaScript string.
    const length = text.length - (short ? text.match(/[\ud800-\udbff]/g)?.length ?? 0 : 0);
    return [
        lines > 1 ? ngettext('%d line', '%d lines', lines).format(lines) : '',
        ngettext('%s character', '%s characters', length)
            // Formatting for the language is slow, and only matters for large numbers.
            .format(length < 1000 ? `${length}` : length.toLocaleString()),
    ].filter(part => part);
}

// The main line of a row.
export function clipTitle(clip) {
    if (clip.kind === 'image')
        return kindName(clip);
    if (clip.kind === 'files')
        return filePaths(clip).slice(0, 5).map(path => GLib.path_get_basename(path)).join(', ');
    return clip.text.trimStart().slice(0, TITLE_LENGTH).split('\n', 1)[0]
        .replace(/\s+/g, ' ').trim() || _('Blank text');
}

// The dimmed second line of a row. It leaves out what the title says already.
export function clipDetails(clip) {
    const parts = {
        image: () => measure(clip),
        files: () => measure(clip),
        text: () => [kindName(clip), ...measure(clip)],
    }[clip.kind]?.() ?? [kindName(clip)];
    return [...parts, formatAge(clip.used)].filter(part => part).join(', ');
}

export function formatName(mime) {
    const names = {
        'text/html': 'HTML',
        'text/rtf': 'RTF',
        'text/uri-list': _('File list'),
        'x-special/gnome-copied-files': _('File list'),
    };
    return names[mime] ??
        mime.split('/').at(-1).split(/[+;]/)[0].replace(/^x-/, '').toUpperCase();
}

function imageFormat(clip) {
    return clip.formats.find(({mime}) => mime.startsWith('image/'));
}

function filePaths(clip) {
    return clip.text.split('\n').filter(path => path);
}

function formatAge(time) {
    if (!time)
        return '';
    const minutes = Math.floor((Date.now() - time) / MINUTE);
    if (minutes < 1)
        return _('just now');
    if (minutes < 60)
        return _('%d min ago').format(minutes);
    const hours = Math.floor(minutes / 60);
    if (hours < 24)
        return _('%d h ago').format(hours);
    const days = Math.floor(hours / 24);
    return ngettext('%d day ago', '%d days ago', days).format(days);
}
