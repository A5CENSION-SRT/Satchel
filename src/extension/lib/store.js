// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {parseColor} from './actions.js';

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
const SAVE_DELAY = 500;
const HASH_CHUNK = 1024 * 1024;
const KINDS = ['text', 'link', 'color', 'image', 'files'];
const COPIED_FILES = 'x-special/gnome-copied-files';
const URI_LIST = 'text/uri-list';

// All disk work runs one task at a time. The queue is shared by all stores: when
// the extension is turned off and on again, the new store must not read the
// files before the old one has finished its final save.
let queue = Promise.resolve();

function enqueue(task) {
    const result = queue.then(task);
    queue = result.catch(() => {});
    return result;
}

export function detectKind(text, mimes) {
    if (mimes.includes(COPIED_FILES))
        return 'files';
    if (mimes.includes(URI_LIST) && text.split('\n').every(line => line.startsWith('/')))
        return 'files';
    // Office apps offer a picture of copied text as well; the text matters more.
    if (!text.trim() && mimes.some(mime => mime.startsWith('image/')))
        return 'image';
    if (/^(https?:\/\/|mailto:)\S+$/i.test(text.trim()))
        return 'link';
    return parseColor(text) ? 'color' : 'text';
}

export class Store {
    // dir is the path of the directory to keep everything in.
    constructor({dir, historyLimit = 100}) {
        this.clips = [];
        this._dir = Gio.File.new_for_path(dir);
        this._index = this._dir.get_child('clips.json');
        this._blobs = this._dir.get_child('blobs');
        this._historyLimit = historyLimit;
        this._callbacks = new Map();
        this._nextHandler = 1;
        this._unusedBlobs = new Set();
        this._loaded = false;
        this._dirty = false;
        this._saveId = 0;
        this._destroyed = false;
    }

    destroy() {
        this._destroyed = true;
        this._callbacks.clear();
        this.flush().catch(logSaveError);
    }

    load() {
        return enqueue(async () => {
            await makePrivateDirectory(this._dir);
            await makePrivateDirectory(this._blobs);

            const entries = await this._readIndex();
            const {blobs, broken} = await this._listFiles();
            this.clips = validClips(entries, blobs);
            this._loaded = true;

            // A broken index may still be repaired by hand, so keep its blobs.
            if (!broken) {
                const used = this._usedBlobs();
                for (const blob of blobs) {
                    if (!used.has(blob))
                        await this._deleteBlob(blob);
                }
            }

            if (this._trim())
                this._changed();
            else
                this._notify();
        });
    }

    get(id) {
        return this.clips.find(clip => clip.id === id) ?? null;
    }

    // Returns null when there is nothing to keep.
    add({text, formats}) {
        return enqueue(async () => {
            // Without the saved clips, the next save would replace them.
            if (!this._loaded)
                throw new Error('The clips are not loaded');

            const paths = copiedPaths(formats);
            if (paths.length > 0)
                text = paths.join('\n');
            const kind = detectKind(text, formats.map(({mime}) => mime));
            if (kind === 'image')
                text = '';
            else if (!text)
                return null;

            const hash = kind === 'image'
                ? await hashBytes(formats.find(({mime}) => mime.startsWith('image/')).bytes)
                : hashText(kind, text);

            let clip = this._findEqual(hash);
            if (!clip || (!clip.pinned && kind !== 'image')) {
                const stored = await this._writeBlobs(formats);
                // The clip can have been removed while the files were written.
                clip = this._findEqual(hash);
                if (clip) {
                    this._release(clip);
                } else {
                    clip = newClip(kind, text, hash);
                    this.clips.push(clip);
                }
                clip.formats = stored;
            }
            this.touch(clip.id);
            return clip;
        });
    }

    addQuill(tag, text) {
        return enqueue(() => {
            if (!this._loaded)
                throw new Error('The clips are not loaded');

            const kind = detectKind(text, []);
            const hash = hashText(kind, text);
            // One value may have several names, each with its own clip.
            let clip = this.clips.find(c => c.hash === hash && (!c.tag || c.tag === tag));
            if (!clip) {
                clip = newClip(kind, text, hash);
                this.clips.push(clip);
            }
            this.setTag(clip.id, tag);
            return clip;
        });
    }

    remove(id) {
        const clip = this.get(id);
        if (!clip)
            return;
        this._discard([clip]);
        this._changed();
    }

    clearUnpinned() {
        this._discard(this.clips.filter(clip => !clip.pinned));
        this._changed();
    }

    setPinned(id, pinned) {
        const clip = this.get(id);
        if (!clip || clip.pinned === pinned)
            return;
        clip.pinned = pinned;
        // Only pinned clips have a tag.
        if (!pinned)
            clip.tag = '';
        this._place(clip);
        this._changed();
    }

    setTag(id, tag) {
        const clip = this.get(id);
        if (!clip)
            return;
        clip.tag = tag;
        if (tag && !clip.pinned) {
            clip.pinned = true;
            this._place(clip);
        }
        this._changed();
    }

    setText(id, text) {
        const clip = this.get(id);
        if (!clip || clip.kind === 'image' || !text || clip.text === text)
            return;
        // The other formats still hold the old text.
        this._release(clip);
        clip.formats = [];
        clip.text = text;
        clip.kind = detectKind(text, []);
        clip.hash = hashText(clip.kind, text);
        this._discard(this.clips.filter(
            other => other !== clip && other.hash === clip.hash && !other.pinned));
        this._changed();
    }

    move(id, delta) {
        const clip = this.get(id);
        if (!clip)
            return;
        const group = this.clips.filter(({pinned}) => pinned === clip.pinned);
        const from = group.indexOf(clip);
        const to = Math.min(Math.max(from + delta, 0), group.length - 1);
        if (to === from)
            return;
        const target = this.clips.indexOf(group[to]);
        this.clips.splice(this.clips.indexOf(clip), 1);
        this.clips.splice(target, 0, clip);
        this._changed();
    }

    touch(id) {
        const clip = this.get(id);
        if (!clip)
            return;
        clip.used = Date.now();
        if (!clip.pinned)
            this._place(clip);
        this._changed();
    }

    setHistoryLimit(limit) {
        this._historyLimit = limit;
        if (this._trim())
            this._changed();
    }

    async readFormats(id) {
        const clip = this.get(id);
        if (!clip)
            return [];
        const reads = await Promise.allSettled(clip.formats.map(async ({mime, blob}) => {
            const [bytes] = await this._blobs.get_child(blob).load_bytes_async(null);
            return {mime, bytes};
        }));
        // One missing file must not stop the other formats from being pasted.
        const formats = reads.filter(({status}) => status === 'fulfilled')
            .map(({value}) => value);
        if (clip.text) {
            formats.unshift({
                mime: 'text/plain;charset=utf-8',
                bytes: encodeText(clip.text),
            });
        }
        return formats;
    }

    blobPath(id, mimePrefix) {
        const format = this.get(id)?.formats.find(({mime}) => mime.startsWith(mimePrefix));
        return format ? this._blobs.get_child(format.blob).get_path() : null;
    }

    connect(callback) {
        const id = this._nextHandler++;
        this._callbacks.set(id, callback);
        return id;
    }

    disconnect(id) {
        this._callbacks.delete(id);
    }

    flush() {
        if (this._saveId)
            GLib.Source.remove(this._saveId);
        this._saveId = 0;
        return enqueue(() => this._save());
    }

    _findEqual(hash) {
        return this.clips.find(clip => clip.hash === hash);
    }

    // Last of the pinned clips, or first of the others.
    _place(clip) {
        this.clips.splice(this.clips.indexOf(clip), 1);
        const firstUnpinned = this.clips.findIndex(({pinned}) => !pinned);
        this.clips.splice(firstUnpinned < 0 ? this.clips.length : firstUnpinned, 0, clip);
    }

    _discard(clips) {
        for (const clip of clips)
            this._release(clip);
        this.clips = this.clips.filter(clip => !clips.includes(clip));
    }

    // Blobs are deleted after the next save, when the index no longer names them.
    _release(clip) {
        for (const {blob} of clip.formats)
            this._unusedBlobs.add(blob);
    }

    _trim() {
        const excess = this.clips.filter(clip => !clip.pinned).slice(this._historyLimit);
        this._discard(excess);
        return excess.length > 0;
    }

    _changed() {
        this._trim();
        this._dirty = true;
        this._notify();
        if (this._saveId || this._destroyed)
            return;
        this._saveId = GLib.timeout_add(PRIORITY, SAVE_DELAY, () => {
            this._saveId = 0;
            this.flush().catch(logSaveError);
            return GLib.SOURCE_REMOVE;
        });
    }

    _notify() {
        for (const callback of this._callbacks.values())
            callback();
    }

    async _save() {
        if (!this._loaded || !this._dirty)
            return;

        this._dirty = false;
        const unused = [...this._unusedBlobs];
        try {
            await writePrivateFile(this._index, encodeText(JSON.stringify(this.clips)));
        } catch (e) {
            this._dirty = true;
            throw e;
        }

        const used = this._usedBlobs();
        for (const blob of unused) {
            this._unusedBlobs.delete(blob);
            if (!used.has(blob))
                await this._deleteBlob(blob);
        }
    }

    async _readIndex() {
        let contents;
        try {
            [contents] = await this._index.load_contents_async(null);
        } catch (e) {
            if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                return [];
            throw e;
        }

        try {
            const entries = JSON.parse(new TextDecoder().decode(contents));
            if (Array.isArray(entries))
                return entries;
        } catch {
            // Handled like any other content that is not a list.
        }
        await this._setAsideIndex();
        return [];
    }

    async _setAsideIndex() {
        for (let n = 0; ; n++) {
            const target = this._dir.get_child(`clips.json.broken${n ? `.${n}` : ''}`);
            try {
                await this._index.move_async(target, Gio.FileCopyFlags.NONE, PRIORITY, null, null);
                return;
            } catch (e) {
                if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
                    throw e;
            }
        }
    }

    async _listFiles() {
        const names = await listNames(this._dir);
        return {
            blobs: new Set(await listNames(this._blobs)),
            broken: names.some(name => name.startsWith('clips.json.broken')),
        };
    }

    _usedBlobs() {
        return new Set(this.clips.flatMap(clip => clip.formats.map(({blob}) => blob)));
    }

    async _writeBlobs(formats) {
        const stored = [];
        for (const {mime, bytes} of formats) {
            // Plain text is kept in the index.
            if (mime.startsWith('text/plain') || mime === 'UTF8_STRING')
                continue;
            const blob = GLib.uuid_string_random();
            await writePrivateFile(this._blobs.get_child(blob), bytes);
            stored.push({mime, blob, size: bytes.get_size()});
        }
        return stored;
    }

    async _deleteBlob(blob) {
        try {
            await this._blobs.get_child(blob).delete_async(PRIORITY, null);
        } catch (e) {
            // A leftover file does no harm; the next load tries again.
            console.warn(`Satchel: could not delete a stored clip: ${e.message}`);
        }
    }
}

function newClip(kind, text, hash) {
    const now = Date.now();
    return {
        id: GLib.uuid_string_random(),
        kind,
        text,
        formats: [],
        hash,
        pinned: false,
        tag: '',
        created: now,
        used: now,
    };
}

// The file could have been edited or damaged: keep only what is usable.
function validClips(entries, blobs) {
    const ids = new Set();
    const clips = [];
    for (const entry of entries) {
        if (typeof entry?.id !== 'string' || ids.has(entry.id) ||
            !KINDS.includes(entry.kind) || typeof entry.text !== 'string' ||
            typeof entry.hash !== 'string' || !Array.isArray(entry.formats))
            continue;

        // Names not found in the blob directory include any that point outside it.
        const formats = entry.formats.filter(format =>
            typeof format?.mime === 'string' && blobs.has(format.blob));
        if (!entry.text && formats.length === 0)
            continue;

        const tag = typeof entry.tag === 'string' ? entry.tag : '';
        ids.add(entry.id);
        clips.push({
            id: entry.id,
            kind: entry.kind,
            text: entry.text,
            formats: formats.map(({mime, blob, size}) => ({mime, blob, size: Number(size) || 0})),
            hash: entry.hash,
            pinned: entry.pinned === true || tag !== '',
            tag,
            created: Number(entry.created) || 0,
            used: Number(entry.used) || 0,
        });
    }
    return [...clips.filter(clip => clip.pinned), ...clips.filter(clip => !clip.pinned)];
}

// One path per copied file, or a URI for a file that has no local path.
function copiedPaths(formats) {
    const files = formats.find(({mime}) => mime === COPIED_FILES);
    const list = files ?? formats.find(({mime}) => mime === URI_LIST);
    if (!list)
        return [];
    const uris = new TextDecoder().decode(list.bytes.toArray()).split(/\r?\n/)
        .filter(line => /^[a-z][a-z0-9+.-]*:\/\//i.test(line));
    // Browsers use the same format for web links.
    if (!files && !uris.every(uri => uri.startsWith('file://')))
        return [];
    return uris.map(uri => Gio.File.new_for_uri(uri).get_path() ?? uri);
}

function encodeText(text) {
    return new GLib.Bytes(new TextEncoder().encode(text));
}

function sha256(bytes) {
    return GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes);
}

function hashText(kind, text) {
    return sha256(encodeText(`${kind}\n${text}`));
}

// Hashes in chunks: 16 MiB in one go would freeze the Shell for about 70 ms.
// The idle callbacks may still run after destroy(), because the final save waits
// for clips that are being added.
async function hashBytes(bytes) {
    const hashes = [];
    for (let offset = 0; offset < bytes.get_size(); offset += HASH_CHUNK) {
        const length = Math.min(HASH_CHUNK, bytes.get_size() - offset);
        hashes.push(sha256(GLib.Bytes.new_from_bytes(bytes, offset, length)));
        await new Promise(resolve => {
            GLib.idle_add_once(GLib.PRIORITY_DEFAULT_IDLE, resolve);
        });
    }
    return sha256(encodeText(hashes.join()));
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

async function listNames(dir) {
    const enumerator = await dir.enumerate_children_async('standard::name',
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, PRIORITY, null);
    const names = [];
    for (;;) {
        const infos = await enumerator.next_files_async(100, PRIORITY, null);
        if (infos.length === 0)
            return names;
        names.push(...infos.map(info => info.get_name()));
    }
}

function logSaveError(e) {
    console.error(`Satchel: could not save the clips: ${e.message}`);
}
