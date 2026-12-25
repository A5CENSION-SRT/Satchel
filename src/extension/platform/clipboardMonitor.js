// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import {decode, encode} from '../lib/clipFiles.js';
import {pathOf} from '../lib/content.js';

Gio._promisify(Meta.Selection.prototype, 'transfer_async', 'transfer_finish');

const CLIPBOARD = Meta.SelectionType.SELECTION_CLIPBOARD;

// Names for UTF-8 text, best first. A clip stores text once, under the first one.
const TEXT_MIMES = ['text/plain;charset=utf-8', 'UTF8_STRING', 'text/plain', 'TEXT', 'STRING'];
const READABLE_TEXT_MIMES = TEXT_MIMES.slice(0, 3);
const IMAGE_MIMES = [
    'image/png', 'image/jpeg', 'image/webp', 'image/gif',
    'image/bmp', 'image/tiff', 'image/svg+xml',
];
const URI_LIST_MIME = 'text/uri-list';
const COPIED_FILES_MIME = 'x-special/gnome-copied-files';
const FILE_MIMES = [URI_LIST_MIME, COPIED_FILES_MIME];

// Set to "secret" by KeePassXC, KDE and other password managers.
const SECRET_MIME = 'x-kde-passwordManagerHint';

// GJS cannot implement read_async(), and read_finish() is not told the type. So a
// source offers one content under several names.
const ClipSource = GObject.registerClass(
class ClipSource extends Meta.SelectionSourceMemory {
    constructor(mimes, bytes) {
        super();
        this._mimes = mimes;
        this._bytes = bytes;
    }

    vfunc_get_mimetypes() {
        return this._mimes;
    }

    vfunc_read_finish(_result) {
        return Gio.MemoryInputStream.new_from_bytes(this._bytes);
    }
});

function pickFormat(formats) {
    const find = test => formats.find(({mime}) => test(mime));
    return find(mime => mime === URI_LIST_MIME) ??
        find(mime => TEXT_MIMES.includes(mime)) ??
        find(mime => mime.startsWith('image/')) ??
        formats[0];
}

function createSource(mime, bytes) {
    if (TEXT_MIMES.includes(mime))
        return new ClipSource(TEXT_MIMES, bytes);
    // Text fields get the address of a file, without a line break after it.
    if (mime === URI_LIST_MIME)
        return new ClipSource([mime, ...TEXT_MIMES], encode(decode(bytes).trimEnd()));
    return new ClipSource([mime], bytes);
}

// Pasting files that were cut from the history must not move them.
function asCopied({mime, bytes}) {
    if (mime !== COPIED_FILES_MIME)
        return {mime, bytes};
    return {mime, bytes: encode(decode(bytes).replace(/^cut\b/, 'copy'))};
}

// Null when the list is not only local files.
function pathsFromUriList(bytes) {
    const paths = decode(bytes).split(/\r?\n/)
        .filter(line => line && !line.startsWith('#'))
        .map(pathOf);
    return paths.length > 0 && paths.every(path => path) ? paths.join('\n') : null;
}

export class ClipboardMonitor {
    constructor({onClip, isPaused, maxBytes}) {
        this._onClip = onClip;
        this._isPaused = isPaused;
        this.maxBytes = maxBytes;

        this._cancellable = null;
        this._ownSource = null;
        this._app = '';
        this._hasOwnerLeft = false;
        this._isUnread = false;

        this._selection = global.display.get_selection();
        this._ownerChangedId = this._selection.connect('owner-changed',
            (_selection, type, source) => {
                if (type === CLIPBOARD)
                    this._onOwnerChanged(source);
            });
    }

    async setClip(formats) {
        const {mime, bytes} = pickFormat(formats);
        this._ownSource = createSource(mime, bytes);
        this._selection.set_owner(CLIPBOARD, this._ownSource);
    }

    _onOwnerChanged(source) {
        // When an app exits, Mutter puts its text back without a password manager's secret
        // mark. That is not a new copy, so the decision about the original holds.
        if (!source) {
            this._hasOwnerLeft = true;
            Promise.resolve().then(() => (this._hasOwnerLeft = false));
            return;
        }
        const isRestored = this._hasOwnerLeft && source instanceof Meta.SelectionSourceMemory;
        this._hasOwnerLeft = false;

        this._cancellable?.cancel();
        this._cancellable = null;

        if (isRestored) {
            if (this._isUnread)
                this._capture(source.get_mimetypes());
            return;
        }

        this._isUnread = false;
        if (source === this._ownSource)
            return;
        this._ownSource = null;

        if (this._isPaused())
            return;

        this._app = Shell.WindowTracker.get_default().focus_app?.get_name() ?? '';

        const mimes = source.get_mimetypes();
        this._isUnread = !mimes.includes(SECRET_MIME);
        this._capture(mimes);
    }

    async _capture(mimes) {
        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;

        if (mimes.includes(SECRET_MIME)) {
            const hint = await this._read(SECRET_MIME, this.maxBytes, cancellable);
            // A mark that cannot be read, or is empty, counts as secret.
            if (!hint || ['', 'secret'].includes(decode(hint).trim()))
                return;
        }

        const pick = names => names.find(name => mimes.includes(name));
        const textMime = pick(READABLE_TEXT_MIMES);
        const wanted = [
            textMime,
            ...FILE_MIMES.filter(mime => mimes.includes(mime)),
            pick(IMAGE_MIMES),
        ].filter(mime => mime);

        const formats = [];
        let remaining = this.maxBytes;
        for (const mime of wanted) {
            // One after the other, so that the size limit covers the whole clip.
            const bytes = await this._read(mime, remaining, cancellable);
            if (cancellable.is_cancelled())
                return;
            if (!bytes || bytes.get_size() === 0)
                continue;
            remaining -= bytes.get_size();
            formats.push({mime: mime === textMime ? TEXT_MIMES[0] : mime, bytes});
        }

        // The app may have exited; Mutter's copy of the text can come next.
        if (formats.length === 0)
            return;
        this._isUnread = false;

        const bytesOf = mime => formats.find(format => format.mime === mime)?.bytes;
        const uriListBytes = bytesOf(URI_LIST_MIME);
        const plainBytes = bytesOf(TEXT_MIMES[0]);
        const text = (uriListBytes && pathsFromUriList(uriListBytes)) ??
            (plainBytes ? decode(plainBytes) : '');
        if (text || formats.some(({mime}) => mime.startsWith('image/')))
            this._onClip({text, formats: formats.map(asCopied), app: this._app});
    }

    // Null when it is too large or the app does not deliver it.
    async _read(mime, limit, cancellable) {
        const output = Gio.MemoryOutputStream.new_resizable();
        try {
            // One more byte tells a transfer that was cut off from a complete one.
            await this._selection.transfer_async(
                CLIPBOARD, mime, limit + 1, output, cancellable);
        } catch (e) {
            if (!cancellable?.is_cancelled())
                console.warn(`Satchel: a copy could not be read as ${mime}: ${e.message}`);
            return null;
        }
        // steal_as_bytes() needs a closed stream.
        output.close(null);
        const bytes = output.steal_as_bytes();
        return bytes.get_size() > limit ? null : bytes;
    }

    destroy() {
        this._selection.disconnect(this._ownerChangedId);
        this._cancellable?.cancel();
        this._cancellable = null;
        this._ownSource = null;
    }
}
