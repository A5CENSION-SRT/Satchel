// SPDX-License-Identifier: GPL-3.0-or-later
//
// The file that Quill entries are exported to and imported from, as bytes.

import {foldName} from './search.js';

const FORMAT = 'satchel-quill';
const VERSION = 1;
const MAX_ENTRIES = 5000;
const MAX_NAME_LENGTH = 200;

// Callers use it too, to refuse a file before reading it.
export const MAX_BACKUP_SIZE = 16 * 1024 * 1024;

// Refuses entries that could not be imported again, such as two with one name.
export function exportQuills(quills) {
    const entries = quills.map(({tag, text}) => ({tag, text}));
    const json = JSON.stringify({format: FORMAT, version: VERSION, entries}, null, 2);
    const bytes = new TextEncoder().encode(`${json}\n`);
    parseQuills(bytes);
    return bytes;
}

// Throws an error with a message fit to show when anything in the file is wrong.
export function parseQuills(bytes) {
    if (bytes.length > MAX_BACKUP_SIZE)
        throw new Error('The backup is too large');

    let backup;
    try {
        backup = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
    } catch {
        // Handled like any other file that is not a backup.
    }
    if (backup?.format !== FORMAT || !Array.isArray(backup.entries))
        throw new Error('This is not a backup of Quill entries');
    if (backup.version !== VERSION)
        throw new Error('This backup was made by another version of Satchel');
    if (backup.entries.length > MAX_ENTRIES)
        throw new Error('The backup has too many entries');

    const names = new Set();
    return backup.entries.map((entry, index) => {
        if (typeof entry?.tag !== 'string' || typeof entry.text !== 'string')
            throw new Error(`Entry ${index + 1} is damaged`);
        const {text} = entry;
        const tag = entry.tag.trim();
        if (!tag || !text.trim())
            throw new Error(`Entry ${index + 1} needs a name and a text`);
        if (tag.length > MAX_NAME_LENGTH)
            throw new Error(`The name of entry ${index + 1} is too long`);
        const name = foldName(tag);
        if (names.has(name))
            throw new Error(`The name “${tag}” is used twice`);
        names.add(name);
        return {tag, text};
    });
}
