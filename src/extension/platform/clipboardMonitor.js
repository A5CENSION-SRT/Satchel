// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

Gio._promisify(Meta.Selection.prototype, 'transfer_async', 'transfer_finish');

const CLIPBOARD = Meta.SelectionType.SELECTION_CLIPBOARD;

// Names under which apps offer and expect UTF-8 text, best first. A clip
// stores text once, under the first name.
const TEXT_MIMES = ['text/plain;charset=utf-8', 'UTF8_STRING', 'text/plain', 'TEXT', 'STRING'];
const READABLE_TEXT_MIMES = TEXT_MIMES.slice(0, 3);
const RICH_TEXT_MIMES = ['text/html', 'text/rtf', 'application/rtf'];
const IMAGE_MIMES = [
    'image/png', 'image/jpeg', 'image/webp', 'image/gif',
    'image/bmp', 'image/tiff', 'image/svg+xml',
];
const URI_LIST_MIME = 'text/uri-list';
const COPIED_FILES_MIME = 'x-special/gnome-copied-files';
const FILE_MIMES = [URI_LIST_MIME, COPIED_FILES_MIME];

// Set to "secret" by KeePassXC, KDE and other password managers.
const SECRET_MIME = 'x-kde-passwordManagerHint';

// GJS cannot implement read_async(), because it takes a callback, and
// read_finish() is not told which type was asked for. So a source written in
// GJS can offer one content under several names, but not several contents.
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

// The one format that is useful in most apps.
function pickFormat(formats) {
    const find = test => formats.find(({mime}) => test(mime));
    return find(mime => mime === URI_LIST_MIME) ??
        find(mime => TEXT_MIMES.includes(mime)) ??
        find(mime => mime.startsWith('image/')) ??
        formats[0];
}

function decode(bytes) {
    return new TextDecoder().decode(bytes.toArray());
}

function encode(text) {
    return new GLib.Bytes(new TextEncoder().encode(text));
}

function createSource(mime, bytes) {
    if (TEXT_MIMES.includes(mime))
        return new ClipSource(TEXT_MIMES, bytes);
    // Text fields get the address of a file, without a line break after it.
    if (mime === URI_LIST_MIME)
        return new ClipSource([mime, ...TEXT_MIMES], encode(decode(bytes).trimEnd()));
    return new ClipSource([mime], bytes);
}

// Files that were cut must not be moved when they are pasted from the history.
function asCopied({mime, bytes}) {
    if (mime !== COPIED_FILES_MIME)
        return {mime, bytes};
    return {mime, bytes: encode(decode(bytes).replace(/^cut\b/, 'copy'))};
}

// One path per line, or null when the list is not only local files.
function pathsFromUriList(bytes) {
    const paths = decode(bytes).split(/\r?\n/)
        .filter(line => line && !line.startsWith('#'))
        .map(uri => Gio.File.new_for_uri(uri).get_path());
    return paths.length > 0 && paths.every(path => path) ? paths.join('\n') : null;
}

export class ClipboardMonitor {
    // maxBytes can be changed later.
    constructor({onClip, isPaused, maxBytes}) {
        this._onClip = onClip;
        this._isPaused = isPaused;
        this.maxBytes = maxBytes;

        this._cancellable = null;
        this._ownSource = null;
        this._app = '';
        this._ownerLeft = false;
        // Whether the current copy may be recorded and has not been read yet.
        this._unread = false;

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
        // When an app exits or clears its selection, Mutter puts the text back
        // on the clipboard at once, without a password manager's secret mark.
        // That is not a new copy: what was decided about the original holds.
        if (!source) {
            this._ownerLeft = true;
            Promise.resolve().then(() => (this._ownerLeft = false));
            return;
        }
        const isRestored = this._ownerLeft && source instanceof Meta.SelectionSourceMemory;
        this._ownerLeft = false;

        this._cancellable?.cancel();
        this._cancellable = null;

        if (isRestored) {
            if (this._unread)
                this._capture(source.get_mimetypes());
            return;
        }

        this._unread = false;
        if (source === this._ownSource)
            return;
        this._ownSource = null;

        if (this._isPaused())
            return;

        this._app = Shell.WindowTracker.get_default().focus_app?.get_name() ?? '';

        const mimes = source.get_mimetypes();
        this._unread = !mimes.includes(SECRET_MIME);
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
            ...RICH_TEXT_MIMES.filter(mime => mimes.includes(mime)),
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
        this._unread = false;

        const bytesOf = mime => formats.find(format => format.mime === mime)?.bytes;
        const uris = bytesOf(URI_LIST_MIME);
        const plain = bytesOf(TEXT_MIMES[0]);
        const text = (uris && pathsFromUriList(uris)) ?? (plain ? decode(plain) : '');
        if (text || formats.some(({mime}) => mime.startsWith('image/')))
            this._onClip({text, formats: formats.map(asCopied), app: this._app});
    }

    // Returns null when the data is too large or the app does not deliver it.
    async _read(mime, limit, cancellable) {
        const output = Gio.MemoryOutputStream.new_resizable();
        try {
            // A transfer stops silently at the given size; one more byte tells
            // a cut-off transfer from a complete one.
            await this._selection.transfer_async(
                CLIPBOARD, mime, limit + 1, output, cancellable);
        } catch {
            return null;
        }
        // steal_as_bytes() needs a closed stream; this one is only memory.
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
