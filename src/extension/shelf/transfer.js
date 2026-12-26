// SPDX-License-Identifier: GPL-3.0-or-later
//
// Items on their way in and out, through a drag or the clipboard.

import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {isLink} from './items.js';

for (const type of [Gdk.Drop, Gdk.Clipboard]) {
    Gio._promisify(type.prototype, 'read_async');
    Gio._promisify(type.prototype, 'read_value_async');
}

// More would be a document, not a note.
export const MAX_NOTE_LENGTH = 100_000;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

// `entries` is [{uri, note}], `note` being the text of a note or null.
export function createProvider(entries) {
    const uris = entries.filter(({note}) => note === null).map(({uri}) => uri);
    const text = entries.map(({uri, note}) => note ?? uri).join('\n');
    if (uris.length === 0)
        return Gdk.ContentProvider.new_for_value(text);
    if (uris.length === entries.length && !uris.some(isLink)) {
        const files = uris.map(uri => Gio.File.new_for_uri(uri));
        return Gdk.ContentProvider.new_for_value(Gdk.FileList.new_from_array(files));
    }
    // A file list is sent through the file transfer portal, which drops links.
    const encode = text => new GLib.Bytes(new TextEncoder().encode(text));
    return Gdk.ContentProvider.new_union([
        Gdk.ContentProvider.new_for_bytes('text/uri-list',
            encode(uris.map(uri => `${uri}\r\n`).join(''))),
        Gdk.ContentProvider.new_for_bytes('text/plain;charset=utf-8', encode(text)),
    ]);
}

export function acceptedFormats() {
    const builder = new Gdk.ContentFormatsBuilder();
    builder.add_gtype(Gdk.FileList.$gtype);
    builder.add_gtype(String.$gtype);
    IMAGE_TYPES.forEach(type => builder.add_mime_type(type));
    return builder.to_formats().union_deserialize_mime_types();
}

// Returns whether there was something to keep. A text goes to `onNote`. Images come before
// links, as a picture from a web page offers its address too.
export async function addFrom(source, items, onNote) {
    const {formats} = source;
    const types = formats.union_deserialize_gtypes();
    let uris = [];
    if (types.contain_gtype(Gdk.FileList.$gtype)) {
        const list = await source.read_value_async(Gdk.FileList.$gtype,
            GLib.PRIORITY_DEFAULT, null);
        uris = list.get_files().map(file => file.get_uri());
    }
    if (uris.every(isLink) && IMAGE_TYPES.some(type => formats.contain_mime_type(type))) {
        const [stream, mime] = await source.read_async(IMAGE_TYPES, GLib.PRIORITY_DEFAULT, null);
        await items.addImage(stream, mime);
        return true;
    }
    if (uris.length === 0) {
        if (!types.contain_gtype(String.$gtype))
            return false;
        const text = await source.read_value_async(String.$gtype, GLib.PRIORITY_DEFAULT, null);
        uris = text.trim().split(/\s+/);
        if (!uris.every(isLink)) {
            const isNote = text.trim() !== '' && text.length <= MAX_NOTE_LENGTH;
            if (isNote)
                onNote(text);
            return isNote;
        }
    }
    items.add(uris);
    return true;
}
