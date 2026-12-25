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

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

export function createProvider(uris) {
    if (!uris.some(isLink)) {
        const files = uris.map(uri => Gio.File.new_for_uri(uri));
        return Gdk.ContentProvider.new_for_value(Gdk.FileList.new_from_array(files));
    }
    // A file list is sent through the file transfer portal, which drops links.
    const encode = text => new GLib.Bytes(new TextEncoder().encode(text));
    return Gdk.ContentProvider.new_union([
        Gdk.ContentProvider.new_for_bytes('text/uri-list', encode(uris.map(uri => `${uri}\r\n`).join(''))),
        Gdk.ContentProvider.new_for_bytes('text/plain;charset=utf-8', encode(uris.join('\n'))),
    ]);
}

export function acceptedFormats() {
    const builder = new Gdk.ContentFormatsBuilder();
    builder.add_gtype(Gdk.FileList.$gtype);
    builder.add_gtype(String.$gtype);
    IMAGE_TYPES.forEach(type => builder.add_mime_type(type));
    return builder.to_formats().union_deserialize_mime_types();
}

// Adds what a Gdk.Drop or Gdk.Clipboard offers to the shelf, and returns
// whether there was something to add. Prefers files, then image data, then
// links: a picture from a web page usually offers its address as well.
export async function addFrom(source, items) {
    const {formats} = source;
    const types = formats.union_deserialize_gtypes();
    let uris = [];
    if (types.contain_gtype(Gdk.FileList.$gtype)) {
        const list = await source.read_value_async(Gdk.FileList.$gtype, GLib.PRIORITY_DEFAULT, null);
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
        if (!uris.every(isLink))
            return false;
    }
    items.add(uris);
    return true;
}
