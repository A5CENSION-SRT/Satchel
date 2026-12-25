// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

Gio._promisify(Gio.File.prototype, 'delete_async');
Gio._promisify(Gio.File.prototype, 'enumerate_children_async');
Gio._promisify(Gio.File.prototype, 'load_bytes_async');
Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(Gio.File.prototype, 'make_directory_async');
Gio._promisify(Gio.File.prototype, 'move_async', 'move_finish');
Gio._promisify(Gio.File.prototype, 'replace_contents_bytes_async', 'replace_contents_finish');
Gio._promisify(Gio.File.prototype, 'set_attributes_async', 'set_attributes_finish');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async');

const PRIORITY = GLib.PRIORITY_DEFAULT;
const INDEX = 'clips.json';
const BROKEN_INDEX = `${INDEX}.broken`;
// How long a damaged index is kept, in seconds, for someone to repair it.
const KEEP_BROKEN = 7 * 24 * 60 * 60;

// The files that clips are kept in: an index, and one file for each long text,
// image or other format, called a blob. Only the user can read them.
export class ClipFiles {
    constructor(dir) {
        this._dir = Gio.File.new_for_path(dir);
        this._index = this._dir.get_child(INDEX);
        this._blobs = this._dir.get_child('blobs');
    }

    // Returns the index, or null when there is none, the names of all blobs, and
    // whether the index was damaged and has been set aside.
    async open() {
        await makePrivateDirectory(this._dir);
        await makePrivateDirectory(this._blobs);
        const {index, isDamaged} = await this._readIndex();
        const blobs = new Set((await listFiles(this._blobs)).map(({name}) => name));
        return {index, blobs, isDamaged};
    }

    writeIndex(index) {
        return writePrivateFile(this._index, encode(JSON.stringify(index)));
    }

    // Deletes the blobs that no clip uses, unless they may belong to a damaged
    // index that is still kept.
    async deleteUnused(blobs, used) {
        const now = Date.now() / 1000;
        let isBrokenKept = false;
        for (const {name, modified} of await listFiles(this._dir)) {
            if (!name.startsWith(BROKEN_INDEX))
                continue;
            if (now - modified > KEEP_BROKEN)
                await this._delete(this._dir.get_child(name));
            else
                isBrokenKept = true;
        }
        for (const blob of isBrokenKept ? [] : blobs) {
            if (!used.has(blob))
                await this.deleteBlob(blob);
        }
    }

    async writeBlob(bytes) {
        const blob = GLib.uuid_string_random();
        await writePrivateFile(this._blobs.get_child(blob), bytes);
        return blob;
    }

    async readBlob(blob) {
        const [bytes] = await this._blobs.get_child(blob).load_bytes_async(null);
        return bytes;
    }

    deleteBlob(blob) {
        return this._delete(this._blobs.get_child(blob));
    }

    blobPath(blob) {
        return this._blobs.get_child(blob).get_path();
    }

    async _delete(file) {
        try {
            await file.delete_async(PRIORITY, null);
        } catch (e) {
            // A leftover file does no harm; the next start tries again.
            console.warn(`Satchel: could not delete a stored clip: ${e.message}`);
        }
    }

    async _readIndex() {
        let contents;
        try {
            [contents] = await this._index.load_contents_async(null);
        } catch (e) {
            if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                return {index: null, isDamaged: false};
            throw e;
        }

        try {
            const index = JSON.parse(new TextDecoder().decode(contents));
            if (Array.isArray(index?.clips))
                return {index, isDamaged: false};
        } catch {
            // Handled like any other content that is not an index.
        }
        await this._setAsideIndex();
        return {index: null, isDamaged: true};
    }

    async _setAsideIndex() {
        for (let n = 0; ; n++) {
            const target = this._dir.get_child(`${BROKEN_INDEX}${n ? `.${n}` : ''}`);
            try {
                await this._index.move_async(target, Gio.FileCopyFlags.NONE, PRIORITY, null, null);
                // Moving keeps the old time, but the week starts now.
                const info = new Gio.FileInfo();
                info.set_modification_date_time(GLib.DateTime.new_now_utc());
                await target.set_attributes_async(info, Gio.FileQueryInfoFlags.NONE, PRIORITY, null);
                return;
            } catch (e) {
                if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
                    throw e;
            }
        }
    }
}

export function encode(text) {
    return new GLib.Bytes(new TextEncoder().encode(text));
}

export function decode(bytes) {
    return new TextDecoder().decode(bytes.toArray());
}

function writePrivateFile(file, bytes) {
    return file.replace_contents_bytes_async(bytes, null, false,
        Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
}

async function makePrivateDirectory(dir) {
    try {
        await dir.make_directory_async(PRIORITY, null);
    } catch (e) {
        if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
            throw e;
    }
    const info = new Gio.FileInfo();
    info.set_attribute_uint32('unix::mode', 0o700);
    await dir.set_attributes_async(info, Gio.FileQueryInfoFlags.NONE, PRIORITY, null);
}

// The name of each file, and when it was changed, in seconds since 1970.
async function listFiles(dir) {
    const enumerator = await dir.enumerate_children_async('standard::name,time::modified',
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, PRIORITY, null);
    const files = [];
    for (;;) {
        const infos = await enumerator.next_files_async(100, PRIORITY, null);
        if (infos.length === 0)
            return files;
        files.push(...infos.map(info => ({
            name: info.get_name(),
            modified: info.get_attribute_uint64('time::modified'),
        })));
    }
}
