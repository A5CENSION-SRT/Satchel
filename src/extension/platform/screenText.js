// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {SelectArea} from 'resource:///org/gnome/shell/ui/screenshot.js';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_async');
Gio._promisify(Shell.Screenshot.prototype, 'screenshot_area');

const ENLARGE_SCRIPT = GLib.build_filenamev([
    GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]),
    '..', 'shelf', 'enlarge.js',
]);
// Tesseract expects print resolution; text on screen is about a third of that.
const ENLARGE = 3;
const MAX_PIXELS = 12e6;
// Anything smaller is a click, not a selection.
const MIN_SIZE = 4;

// Lets the user select an area of the screen and reads the text in it.
export class ScreenText {
    constructor({getLanguage}) {
        this._getLanguage = getLanguage;
        this._cancellable = new Gio.Cancellable();
        this._selectArea = null;
    }

    destroy() {
        this._cancellable.cancel();
        this._selectArea?.destroy();
    }

    async capture() {
        if (this._selectArea)
            return null;
        if (!GLib.find_program_in_path('tesseract'))
            throw new Error(_('Install Tesseract to copy text from the screen (package tesseract-ocr)'));

        const area = await this._select();
        if (!area || area.width < MIN_SIZE || area.height < MIN_SIZE)
            return null;

        try {
            return await this._read(area);
        } catch (e) {
            if (this._cancellable.is_cancelled())
                return null;
            throw e;
        }
    }

    // Resolves to null when cancelled with Escape or by destroy().
    async _select() {
        const selectArea = new SelectArea();
        this._selectArea = selectArea;
        // SelectArea never settles its promise when it is destroyed early.
        const destroyed = new Promise(resolve => {
            selectArea.connect('destroy', () => resolve(null));
        });
        try {
            const area = await Promise.race([selectArea.selectAsync(), destroyed]);
            // After a click without a drag, SelectArea returns the area between
            // the pointer and the corner of the screen, without having drawn it.
            return area && selectArea._rubberband?.visible === false ? null : area;
        } finally {
            this._selectArea = null;
        }
    }

    async _read({x, y, width, height}) {
        const stream = Gio.MemoryOutputStream.new_resizable();
        await new Shell.Screenshot().screenshot_area(x, y, width, height, stream);
        stream.close(null);

        const factor = Math.max(1, Math.min(ENLARGE, Math.sqrt(MAX_PIXELS / (width * height))));
        const enlarged = await this._run(
            ['gjs', '-m', ENLARGE_SCRIPT, ...[width, height].map(n => `${Math.round(n * factor)}`)],
            stream.steal_as_bytes());
        if (!enlarged.ok)
            throw new Error(_('The selected area could not be read'));

        const language = this._getLanguage();
        const result = await this._run(
            ['tesseract', 'stdin', 'stdout', '-l', language, '--psm', '6'], enlarged.stdout);
        if (!result.ok) {
            throw new Error(_('Tesseract could not read the text. Is its “%s” language installed?')
                .replace('%s', language));
        }
        return new TextDecoder().decode(result.stdout.toArray()).trim();
    }

    async _run(argv, input) {
        const process = Gio.Subprocess.new(argv,
            Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE |
            Gio.SubprocessFlags.STDERR_SILENCE);
        try {
            const [stdout] = await process.communicate_async(input, this._cancellable);
            return {ok: process.get_successful(), stdout};
        } catch (e) {
            process.force_exit();
            // It stopped without reading its input, because it could not start.
            if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.BROKEN_PIPE))
                return {ok: false};
            throw e;
        }
    }
}
