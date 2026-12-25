// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {parseColor} from './actions.js';
import {decode, encode} from './clipFiles.js';
import {parsePhone} from './phone.js';

const HASH_CHUNK_BYTES = 1024 * 1024;
const MAX_CONTACT_LENGTH = 320;
const EMAIL = /^[^\s@<>()[\]\\,;:"?&#%/]+@([\p{L}\d-]+\.)+\p{L}{2,}$/u;
const COPIED_FILES = 'x-special/gnome-copied-files';
const URI_LIST = 'text/uri-list';

export function detectKind(text, mimes) {
    if (mimes.includes(COPIED_FILES))
        return 'files';
    if (mimes.includes(URI_LIST) && text.split('\n').every(line => /^(\/|file:\/\/)/.test(line)))
        return 'files';
    // Office apps add a picture of copied text; the text wins.
    if (!text.trim() && mimes.some(mime => mime.startsWith('image/')))
        return 'image';
    const trimmed = text.trim();
    if (/^https?:\/\/\S+$/i.test(trimmed))
        return 'link';
    // Clips can be megabytes long, so only short texts are checked further.
    if (trimmed.length > MAX_CONTACT_LENGTH)
        return 'text';
    if (/^mailto:\S+$/i.test(trimmed) || EMAIL.test(trimmed))
        return 'email';
    if (parsePhone(trimmed))
        return 'phone';
    return parseColor(trimmed) ? 'color' : 'text';
}

// One path per copied file, or a URI for a file that has no local path.
export function copiedPaths(formats) {
    const files = formats.find(({mime}) => mime === COPIED_FILES);
    const list = files ?? formats.find(({mime}) => mime === URI_LIST);
    if (!list)
        return [];
    const uris = decode(list.bytes).split(/\r?\n/)
        .filter(line => /^[a-z][a-z0-9+.-]*:\/\//i.test(line));
    // Browsers use the same format for web links.
    if (!files && !uris.every(uri => uri.startsWith('file://')))
        return [];
    return uris.map(uri => pathOf(uri) ?? uri);
}

// Null for a file with no local path, or a name that GJS cannot convert.
export function pathOf(uri) {
    try {
        return Gio.File.new_for_uri(uri).get_path();
    } catch {
        return null;
    }
}

// Hashes a chunk at a time, so that the caller can pause in between.
export function* chunkHashes(bytes) {
    for (let offset = 0; offset < bytes.get_size(); offset += HASH_CHUNK_BYTES) {
        const length = Math.min(HASH_CHUNK_BYTES, bytes.get_size() - offset);
        yield GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256,
            GLib.Bytes.new_from_bytes(bytes, offset, length));
    }
}

export function joinHashes(hashes) {
    return hashes.length === 1 ? hashes[0]
        : GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, encode(hashes.join()));
}

export function hashText(kind, text) {
    return joinHashes([...chunkHashes(encode(`${kind}\n${text}`))]);
}
