// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

Gio._promisify(Gio.File.prototype, 'create_async');
Gio._promisify(Gio.OutputStream.prototype, 'splice_async');

export function isLink(uri) {
    return /^https?:/i.test(uri);
}

// The ordered list of URIs on the shelf. Every change is saved at once,
// because the Shell may stop this process at any time.
export class ShelfItems {
    constructor(dir) {
        this._index = GLib.build_filenamev([dir, 'shelf.json']);
        this._imageDir = GLib.build_filenamev([dir, 'shelf']);
        this.uris = [];
        this.onChanged = () => {};
        GLib.mkdir_with_parents(this._imageDir, 0o700);
    }

    load() {
        if (!GLib.file_test(this._index, GLib.FileTest.EXISTS))
            return;
        try {
            const [, bytes] = GLib.file_get_contents(this._index);
            const {uris} = JSON.parse(new TextDecoder().decode(bytes));
            this.uris = uris.filter(uri => typeof uri === 'string');
        } catch (e) {
            printerr(`Satchel: the shelf list cannot be read, starting a new one: ${e.message}`);
            GLib.rename(this._index, `${this._index}.broken`);
        }
    }

    add(uris) {
        this.uris = [...new Set([...this.uris, ...uris])];
        this._save();
    }

    // Keeps image data that was dragged without a file, such as from a web page.
    async addImage(stream, mime) {
        const extension = mime.split('/')[1].replace('jpeg', 'jpg');
        const name = GLib.DateTime.new_now_local().format('Image %Y-%m-%d %H.%M.%S');
        const [file, output] = await this._createImage(name, extension);
        try {
            await output.splice_async(stream,
                Gio.OutputStreamSpliceFlags.CLOSE_SOURCE | Gio.OutputStreamSpliceFlags.CLOSE_TARGET,
                GLib.PRIORITY_DEFAULT, null);
        } catch (e) {
            GLib.unlink(file.get_path());
            throw e;
        }
        this.add([file.get_uri()]);
    }

    // Images that arrive in the same second are numbered.
    async _createImage(name, extension) {
        for (let n = 1; ; n++) {
            const suffix = n > 1 ? ` (${n})` : '';
            const file = Gio.File.new_for_path(
                GLib.build_filenamev([this._imageDir, `${name}${suffix}.${extension}`]));
            try {
                return [file, await file.create_async(
                    Gio.FileCreateFlags.PRIVATE, GLib.PRIORITY_DEFAULT, null)];
            } catch (e) {
                if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
                    throw e;
            }
        }
    }

    remove(uris) {
        this.uris = this.uris.filter(uri => !uris.includes(uri));
        uris.forEach(uri => this._trashImage(uri));
        this._save();
    }

    // Only images saved by addImage(), never the user's own files. They go to the
    // trash, as there may be no other copy.
    _trashImage(uri) {
        const path = Gio.File.new_for_uri(uri).get_path();
        if (path && GLib.path_get_dirname(path) === this._imageDir) {
            try {
                Gio.File.new_for_path(path).trash(null);
            } catch (e) {
                // It is gone already, or there is no trash; then it stays where it is.
                printerr(`Satchel: an image was not moved to the trash: ${e.message}`);
            }
        }
    }

    _save() {
        GLib.file_set_contents_full(this._index, JSON.stringify({uris: this.uris}),
            GLib.FileSetContentsFlags.CONSISTENT, 0o600);
        this.onChanged();
    }
}
