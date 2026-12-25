// SPDX-License-Identifier: GPL-3.0-or-later

import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {ClipFiles, decode, encode} from './clipFiles.js';
import {chunkHashes, copiedPaths, detectKind, hashText, joinHashes} from './content.js';
import {foldName} from './search.js';

Gio._promisify(GdkPixbuf.Pixbuf, 'get_file_info_async', 'get_file_info_finish');

const PRIORITY = GLib.PRIORITY_DEFAULT;
const SAVE_DELAY = 500;
// After a save that failed, for example because the disk was full.
const RETRY_DELAY = 60 * 1000;
const UNDO_TIME = 5 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
// The index is written after every change, so longer texts have their own file.
const MAX_INDEX_TEXT = 16 * 1024;

// All disk work runs one task at a time. The queue is shared by all stores: when
// the extension is turned off and on again, the new store must not read the
// files before the old one has finished its final save.
let queue = Promise.resolve();

function enqueue(task) {
    const result = queue.then(task);
    queue = result.catch(() => {});
    return result;
}

export class Store {
    // dir is the path of the directory to keep everything in; the times are in ms.
    constructor({dir, historyLimit = 100, undoTime = UNDO_TIME, retryDelay = RETRY_DELAY}) {
        this.clips = [];
        // Whether load() found an index that it could not read.
        this.isDamaged = false;
        this._files = new ClipFiles(dir);
        this._historyLimit = historyLimit;
        this._maxAge = Infinity;
        this._undoTime = undoTime;
        this._retryDelay = retryDelay;
        // Entries whose text can't be read now. They are kept for a later start.
        this._unreadable = [];
        // What undo() can bring back, oldest first.
        this._removals = [];
        this._callbacks = new Map();
        this._nextHandler = 1;
        this._unusedBlobs = new Set();
        this._loaded = false;
        this._dirty = false;
        this._saveId = 0;
        this._tidyId = 0;
        this._pauseId = 0;
        this._destroyed = false;
    }

    // Removed clips are saved with the others, so that undo() still works after
    // the screen was locked, which turns extensions off.
    destroy() {
        this._destroyed = true;
        this._callbacks.clear();
        this._setTidyTimer(Infinity);
        if (this._pauseId) {
            GLib.Source.remove(this._pauseId);
            this._pauseId = 0;
            this._resume();
        }
        this.flush().catch(logSaveError);
    }

    load() {
        return enqueue(async () => {
            const {index, blobs, isDamaged} = await this._files.open();
            this.isDamaged = isDamaged;
            this.clips = await this._readClips(index?.clips ?? [], blobs);
            const removals = Array.isArray(index?.removals) ? index.removals : [];
            for (const removal of removals) {
                // The clock may have been changed since.
                if (Array.isArray(removal?.clips) && Array.isArray(removal.order) &&
                    removal.deadline > Date.now() &&
                    removal.deadline <= Date.now() + this._undoTime) {
                    this._removals.push(
                        {...removal, clips: await this._readClips(removal.clips, blobs)});
                }
            }
            this._loaded = true;
            await this._files.deleteUnused(blobs, this._usedBlobs());

            // What is too old to be undone must not stay in the index either.
            if (this._tidy() || this._removals.length < removals.length)
                this._changed();
            else
                this._notify();
        });
    }

    async _readClips(entries, blobs) {
        const complete = [];
        for (const entry of entries) {
            if (blobs.has(entry?.textBlob)) {
                try {
                    entry.text = decode(await this._files.readBlob(entry.textBlob));
                } catch (e) {
                    console.warn(`Satchel: a stored clip could not be read: ${e.message}`);
                    this._unreadable.push(entry);
                    continue;
                }
            }
            complete.push(entry);
        }
        return validClips(complete, blobs);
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
                ? await this._hash(formats.find(({mime}) => mime.startsWith('image/')).bytes)
                : await this._hash(encode(`${kind}\n${text}`));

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
            if (clip) {
                this._remember(clip);
                this.setText(clip.id, text);
            }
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

    remove(...ids) {
        this._removeUndoably(this.clips.filter(clip => ids.includes(clip.id)));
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
        const ids = clips.map(({id}) => id);
        // One that was only changed is still there. A text that it got since then
        // goes to the history, so that it is not lost instead.
        for (const {id, hash} of clips) {
            const current = this.get(id);
            if (!current)
                continue;
            if (current.hash === hash || this._findEqual(current.hash) !== current) {
                this._discard([current]);
            } else {
                Object.assign(current, {
                    id: GLib.uuid_string_random(), pinned: false, tag: '', note: false,
                    used: Date.now(),
                });
                this._place(current);
            }
        }
        // Backwards, so that the clip that came after each one is already there.
        for (const clip of clips.toReversed())
            this._bringBack(clip, order);
        this._changed();
        return ids.filter(id => this.get(id));
    }

    setPinned(id, pinned) {
        const clip = this.get(id);
        if (!clip || clip.pinned === pinned)
            return;
        if (clip.tag || clip.note)
            this._remember(clip);
        clip.pinned = pinned;
        if (!pinned) {
            // Only pinned clips have a tag or are notes.
            clip.tag = '';
            clip.note = false;
            // Otherwise an old one would be cleared at once.
            clip.used = Date.now();
            this._discard(this.clips.filter(other =>
                other !== clip && !other.pinned && other.hash === clip.hash));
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
        clip.textBlob = '';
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
            return {mime, bytes: await this._files.readBlob(blob)};
        }));
        // One missing file must not stop the other formats from being pasted.
        const formats = reads.filter(({status}) => status === 'fulfilled')
            .map(({value}) => value);
        if (clip.text) {
            formats.unshift({
                mime: 'text/plain;charset=utf-8',
                bytes: encode(clip.text),
            });
        }
        return formats;
    }

    blobPath(id, mimePrefix) {
        const format = this.get(id)?.formats.find(({mime}) => mime.startsWith(mimePrefix));
        return format ? this._files.blobPath(format.blob) : null;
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

    // Lets undo() bring a clip back as it is now, before it loses its name or text.
    _remember(clip) {
        this._removals.push({
            clips: [{...clip}],
            order: this.clips.map(({id}) => id),
            deadline: Date.now() + this._undoTime,
        });
    }

    // The files stay until the removal can't be undone any more.
    _removeUndoably(clips) {
        if (clips.length === 0)
            return;
        this._removals.push({
            clips,
            order: this.clips.map(({id}) => id),
            deadline: Date.now() + this._undoTime,
        });
        this.clips = this.clips.filter(clip => !clips.includes(clip));
        this._changed();
    }

    // order has the ids of all clips from before the removal.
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

        const next = order.slice(order.indexOf(clip.id) + 1).map(id => this.get(id))
            .find(other => other?.pinned === clip.pinned);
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
        blobsOf(clip).forEach(blob => this._unusedBlobs.add(blob));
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
        this._saveIn(SAVE_DELAY);
    }

    _saveIn(delay) {
        if (this._saveId || this._destroyed)
            return;
        this._saveId = GLib.timeout_add(PRIORITY, delay, () => {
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
            await this._writeLongTexts();
            await this._files.writeIndex({
                version: 1,
                clips: [...this.clips.map(toEntry), ...this._unreadable],
                removals: this._removals.map(
                    removal => ({...removal, clips: removal.clips.map(toEntry)})),
            });
        } catch (e) {
            this._dirty = true;
            this._saveIn(this._retryDelay);
            throw e;
        }

        const used = this._usedBlobs();
        for (const blob of unused) {
            this._unusedBlobs.delete(blob);
            if (!used.has(blob))
                await this._files.deleteBlob(blob);
        }
    }

    async _writeLongTexts() {
        for (const clip of this._allClips()) {
            const {text} = clip;
            if (text.length <= MAX_INDEX_TEXT || clip.textBlob)
                continue;
            const blob = await this._files.writeBlob(encode(text));
            // The clip can have been changed or dropped while the file was written.
            if (clip.text === text && this._allClips().includes(clip))
                clip.textBlob = blob;
            else
                this._unusedBlobs.add(blob);
        }
    }

    // Also those that undo() can bring back.
    _allClips() {
        return [...this.clips, ...this._removals.flatMap(({clips}) => clips)];
    }

    _usedBlobs() {
        return new Set([
            ...this._allClips().flatMap(blobsOf),
            ...this._unreadable.map(({textBlob}) => textBlob),
        ]);
    }

    async _writeBlobs(formats) {
        const stored = [];
        for (const {mime, bytes} of formats) {
            // Plain text is kept as the text of the clip.
            if (mime.startsWith('text/plain') || mime === 'UTF8_STRING')
                continue;
            const blob = await this._files.writeBlob(bytes);
            stored.push({mime, blob, size: bytes.get_size()});
        }
        return stored;
    }

    async _readImageSize(formats) {
        const {blob} = formats.find(({mime}) => mime.startsWith('image/'));
        try {
            const [format, width, height] = await GdkPixbuf.Pixbuf.get_file_info_async(
                this._files.blobPath(blob), null);
            return format ? {width, height} : {};
        } catch {
            // The size is only shown to the user, so a clip is fine without it.
            return {};
        }
    }

    // Like hashText(), but lets the Shell draw in between: 16 MiB in one go would
    // freeze it for about 70 ms.
    async _hash(bytes) {
        const hashes = [];
        for (const hash of chunkHashes(bytes)) {
            hashes.push(hash);
            await this._pause();
        }
        return joinHashes(hashes);
    }

    _pause() {
        return new Promise(resolve => {
            if (this._destroyed) {
                resolve();
                return;
            }
            this._resume = resolve;
            this._pauseId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._pauseId = 0;
                resolve();
                return GLib.SOURCE_REMOVE;
            });
        });
    }
}

function newClip(kind, text, hash) {
    const now = Date.now();
    return {
        id: GLib.uuid_string_random(),
        kind,
        text,
        textBlob: '',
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
            typeof entry.text !== 'string' ||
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
            // An older or newer version may know other kinds.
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
            textBlob: blobs.has(entry.textBlob) ? entry.textBlob : '',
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

// The form in which a clip is written to the index.
function toEntry(clip) {
    return clip.textBlob ? {...clip, text: ''} : clip;
}

function blobsOf({formats, textBlob}) {
    return [...formats.map(({blob}) => blob), ...textBlob ? [textBlob] : []];
}

function logSaveError(e) {
    console.error(`Satchel: could not save the clips: ${e.message}`);
}
