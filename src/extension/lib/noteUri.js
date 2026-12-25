// SPDX-License-Identifier: GPL-3.0-or-later

const PREFIX = 'satchel-note:';

// How the shelf refers to a quick note, whose text stays in the store.
export function toNoteUri(id) {
    return `${PREFIX}${id}`;
}

export function getNoteId(uri) {
    return uri.startsWith(PREFIX) ? uri.slice(PREFIX.length) : null;
}
