// SPDX-License-Identifier: GPL-3.0-or-later

import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {parseColor} from './actions.js';
import {parsePhone} from './phone.js';
import {foldName} from './search.js';

Gio._promisify(GdkPixbuf.Pixbuf, 'get_file_info_async', 'get_file_info_finish');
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
const UNDO_TIME = 5 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const HASH_CHUNK = 1024 * 1024;
const MAX_CONTACT_LENGTH = 320;
const KINDS = ['text', 'link', 'email', 'phone', 'color', 'image', 'files'];
const EMAIL = /^[^\s@<>()[\]\\,;:"?&#%/]+@([\p{L}\d-]+\.)+\p{L}{2,}$/u;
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
    const trimmed = text.trim();
    if (/^https?:\/\/\S+$/i.test(trimmed))
        return 'link';
    // Clips can be megabytes long, so look closer only at short ones.
    if (trimmed.length > MAX_CONTACT_LENGTH)
        return 'text';
    if (/^mailto:\S+$/i.test(trimmed) || EMAIL.test(trimmed))
        return 'email';
    if (parsePhone(trimmed))
        return 'phone';
    return parseColor(trimmed) ? 'color' : 'text';
}

export class Store {
    // dir is the path of the directory to keep everything in; undoTime is in ms.
    constructor({dir, historyLimit = 100, undoTime = UNDO_TIME}) {
        this.clips = [];
        this._dir = Gio.File.new_for_path(dir);
        this._index = this._dir.get_child('clips.json');
        this._blobs = this._dir.get_child('blobs');
        this._historyLimit = historyLimit;
        this._maxAge = Infinity;
        this._undoTime = undoTime;
        // What undo() can bring back, oldest first.
        this._removals = [];
        this._callbacks = new Map();
        this._nextHandler = 1;
        this._unusedBlobs = new Set();
        this._loaded = false;
        this._dirty = false;
        this._saveId = 0;
        this._tidyId = 0;
        this._destroyed = false;
    }

    destroy() {
        this._destroyed = true;
        this._callbacks.clear();
        this._forgetRemovals(this._removals);
        this._setTidyTimer(Infinity);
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

            if (this._tidy())
                this._changed();
            else
                this._notify();
        });
    }

    get(id) {
        return this.clips.find(clip => clip.id === id) ?? null;
    }

    // Returns null when there is nothing to keep.
    add({text, formats, app = ''}) {
        return enqueue(async () => {
            this._requireLoaded();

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
                const size = kind === 'image' ? await this._readImageSize(stored) : {};
                // The clip can have been removed while the files were written.
                clip = this._findEqual(hash);
                if (clip) {
                    this._release(clip);
                } else {
                    clip = newClip(kind, text, hash);
                    this.clips.push(clip);
                }
                clip.formats = stored;
                Object.assign(clip, size);
            }
            if (app)
                clip.app = app;
            this.touch(clip.id);
            return clip;
        });
    }

    // Names are unique: when an entry has this one already, it gets the new text.
    addQuill(tag, text) {
        return enqueue(() => {
            this._requireLoaded();
            let clip = this.quillNamed(tag);
            if (clip?.kind === 'image')
                throw new Error('A picture already has this name');
            if (clip)
                this.setText(clip.id, text);
            // One value may have several names, each with its own clip.
            clip ??= this._findOrAddText(text, other => !other.tag);
            this.setTag(clip.id, tag.trim());
            return clip;
        });
    }

    quillNamed(tag) {
        const name = foldName(tag);
        return this.clips.find(clip => clip.tag && foldName(clip.tag) === name) ?? null;
    }

    addNote(text) {
        return enqueue(() => {
            this._requireLoaded();
            const clip = this._findOrAddText(text);
            clip.note = true;
            this._pin(clip);
            this._changed();
            return clip;
        });
    }

    remove(id) {
        this._removeUndoably(this.clips.filter(clip => clip.id === id));
    }

    clearUnpinned() {
        this._removeUndoably(this.clips.filter(clip => !clip.pinned));
    }

    get canUndo() {
        return this._removals.at(-1)?.deadline > Date.now();
    }

    // Brings back the clips of the newest removal and returns their ids.
    undo() {
        if (!this.canUndo)
            return [];
        const {clips, order} = this._removals.pop();
        // Backwards, so that the clip that came after each one is already there.
        for (const clip of clips.toReversed())
            this._bringBack(clip, order);
        this._changed();
        return clips.map(({id}) => id).filter(id => this.get(id));
    }

    setPinned(id, pinned) {
        const clip = this.get(id);
        if (!clip || clip.pinned === pinned)
            return;
        clip.pinned = pinned;
        if (!pinned) {
            // Only pinned clips have a tag or are notes.
            clip.tag = '';
            clip.note = false;
            // Otherwise an old one would be cleared at once.
            clip.used = Date.now();
        }
        this._place(clip);
        this._changed();
    }

    setTag(id, tag) {
        const clip = this.get(id);
        if (!clip)
            return;
        clip.tag = tag;
        if (tag)
            this._pin(clip);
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
        if (this._tidy())
            this._changed();
    }

    // 0 keeps unpinned clips however old they are.
    setAutoClearDays(days) {
        this._maxAge = days > 0 ? days * DAY : Infinity;
        if (this._tidy())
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

    // Without the saved clips, the next save would replace them.
    _requireLoaded() {
        if (!this._loaded)
            throw new Error('The clips are not loaded');
    }

    _findEqual(hash) {
        return this.clips.find(clip => clip.hash === hash);
    }

    _findOrAddText(text, isUsable = () => true) {
        const kind = detectKind(text, []);
        const hash = hashText(kind, text);
        let clip = this.clips.find(other => other.hash === hash && isUsable(other));
        if (!clip) {
            clip = newClip(kind, text, hash);
            this.clips.push(clip);
        }
        return clip;
    }

    _pin(clip) {
        if (clip.pinned)
            return;
        clip.pinned = true;
        this._place(clip);
    }

    // Last of the pinned clips, or first of the others.
    _place(clip) {
        this.clips.splice(this.clips.indexOf(clip), 1);
        const firstUnpinned = this.clips.findIndex(({pinned}) => !pinned);
        this.clips.splice(firstUnpinned < 0 ? this.clips.length : firstUnpinned, 0, clip);
    }

    // The files stay until the removal can't be undone any more.
    _removeUndoably(clips) {
        if (clips.length === 0)
            return;
        this._removals.push({
            clips,
            order: this.clips,
            deadline: Date.now() + this._undoTime,
        });
        this.clips = this.clips.filter(clip => !clips.includes(clip));
        this._changed();
    }

    // order is the list of clips from before the removal.
    _bringBack(clip, order) {
        // Names are unique. Without its name, the clip is still pinned.
        if (clip.tag && this.quillNamed(clip.tag))
            clip.tag = '';
        // The same content may have been copied, pinned or named again since.
        const equals = this.clips.filter(({hash}) => hash === clip.hash);
        if (equals.some(({pinned, tag}) =>
            (pinned || !clip.pinned) && (!clip.tag || clip.tag === tag))) {
            this._release(clip);
            return;
        }
        this._discard(equals.filter(({pinned}) => !pinned));

        const next = order.slice(order.indexOf(clip) + 1).find(
            other => other.pinned === clip.pinned && this.clips.includes(other));
        const groupEnd = clip.pinned
            ? this.clips.filter(({pinned}) => pinned).length : this.clips.length;
        this.clips.splice(next ? this.clips.indexOf(next) : groupEnd, 0, clip);
    }

    _forgetRemovals(removals) {
        if (removals.length === 0)
            return;
        removals.forEach(({clips}) => clips.forEach(clip => this._release(clip)));
        this._removals = this._removals.filter(removal => !removals.includes(removal));
        // Files are deleted by a save.
        this._dirty = true;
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

    // Drops all that is too old or too much, and sets the timer for what is next to
    // get too old. Returns whether something was dropped.
    _tidy() {
        const now = Date.now();
        const expired = this._removals.filter(({deadline}) => deadline <= now);
        this._forgetRemovals(expired);

        const unpinned = this.clips.filter(({pinned}) => !pinned);
        const isExcess = ({used}, index) =>
            index >= this._historyLimit || used + this._maxAge <= now;
        const excess = unpinned.filter(isExcess);
        this._discard(excess);

        const next = Math.min(
            ...this._removals.map(({deadline}) => deadline),
            ...unpinned.filter(clip => !excess.includes(clip)).map(({used}) => used + this._maxAge));
        this._setTidyTimer(next - now);
        return expired.length + excess.length > 0;
    }

    // No timer runs while nothing can get too old.
    _setTidyTimer(delay) {
        if (this._tidyId)
            GLib.Source.remove(this._tidyId);
        this._tidyId = 0;
        if (delay === Infinity || this._destroyed)
            return;
        // In seconds, because a year in milliseconds is too large a number here.
        this._tidyId = GLib.timeout_add_seconds(PRIORITY, Math.ceil(delay / 1000), () => {
            this._tidyId = 0;
            if (this._tidy())
                this._changed();
            return GLib.SOURCE_REMOVE;
        });
    }

    _changed() {
        this._tidy();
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

    async _readImageSize(formats) {
        const {blob} = formats.find(({mime}) => mime.startsWith('image/'));
        try {
            const [format, width, height] = await GdkPixbuf.Pixbuf.get_file_info_async(
                this._blobs.get_child(blob).get_path(), null);
            return format ? {width, height} : {};
        } catch {
            // The size is only shown to the user, so a clip is fine without it.
            return {};
        }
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
        note: false,
        app: '',
        width: 0,
        height: 0,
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

        const {text} = entry;
        let {kind, hash} = entry;
        if (kind !== 'image' && kind !== 'files') {
            // An older version may have known fewer kinds.
            kind = detectKind(text, formats.map(({mime}) => mime));
            if (kind !== entry.kind)
                hash = hashText(kind, text);
        }
        const tag = typeof entry.tag === 'string' ? entry.tag : '';
        const note = entry.note === true;
        ids.add(entry.id);
        clips.push({
            id: entry.id,
            kind,
            text,
            formats: formats.map(({mime, blob, size}) => ({mime, blob, size: Number(size) || 0})),
            hash,
            pinned: entry.pinned === true || tag !== '' || note,
            tag,
            note,
            app: typeof entry.app === 'string' ? entry.app : '',
            width: Number(entry.width) || 0,
            height: Number(entry.height) || 0,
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
