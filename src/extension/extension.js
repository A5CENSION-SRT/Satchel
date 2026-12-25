// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {applyAction} from './lib/actions.js';
import {EmojiIndex} from './lib/emoji.js';
import {linesToUris, urisToLines} from './lib/parts.js';
import {PasteStack} from './lib/pasteStack.js';
import {Store} from './lib/store.js';
import {Caret} from './platform/caret.js';
import {ClipboardMonitor} from './platform/clipboardMonitor.js';
import {clearMessages, tell} from './platform/messages.js';
import {Paster} from './platform/paster.js';
import {ScreenText} from './platform/screenText.js';
import {ShelfController} from './platform/shelfController.js';
import {Shortcuts} from './platform/shortcuts.js';
import {Service} from './service.js';
import {Indicator} from './ui/indicator.js';
import {Popup} from './ui/popup.js';

// Files for an app, from a text with one path per line.
function filesContent(text) {
    const uris = linesToUris(text).map(uri => `${uri}\r\n`).join('');
    const bytes = new GLib.Bytes(new TextEncoder().encode(uris));
    return {text, formats: [{mime: 'text/uri-list', bytes}]};
}

export default class SatchelExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._stack = new PasteStack();
        this._emoji = new EmojiIndex();
        this._emoji.usage = this._settings.get_value('emoji-usage').recursiveUnpack();

        this._store = new Store({
            dir: GLib.build_filenamev([GLib.get_user_data_dir(), 'satchel']),
            historyLimit: this._settings.get_int('history-limit'),
        });
        this._store.setAutoClearDays(this._settings.get_int('auto-clear-days'));
        this._settings.connectObject(
            'changed::history-limit', () => {
                this._store.setHistoryLimit(this._settings.get_int('history-limit'));
            },
            'changed::auto-clear-days', () => {
                this._store.setAutoClearDays(this._settings.get_int('auto-clear-days'));
            }, this);

        this._service = new Service({store: this._store});
        this._paster = null;
        this._monitor = null;
        this._caret = new Caret();

        this._screenText = new ScreenText({
            getLanguage: () => this._settings.get_string('ocr-language'),
        });
        this._shelf = new ShelfController({
            extensionPath: this.path,
            settings: this._settings,
            onPaste: (uris, copyOnly) => this._run(this._pasteUris(uris, copyOnly)),
        });
        this._popup = new Popup({
            store: this._store,
            emojiIndex: this._emoji,
            settings: this._settings,
            onPaste: request => this._run(this._paste({
                ...request,
                copyOnly: this._isCopyOnly(request.copyOnly),
            })),
            onPasteParts: (parts, clips, copyOnly) =>
                this._run(this._pasteParts(parts, clips, copyOnly)),
            onAction: (id, clip) => this._run(this._applyAction(id, clip)),
            onStack: clip => this._stack.push(clip.id),
            openPrefs: () => this.openPreferences(),
        });
        this._indicator = new Indicator({
            settings: this._settings,
            stack: this._stack,
            onOpen: () => this._popup.open('clipboard', this._caret.getAnchor()),
            onCopyScreenText: () => this._run(this._copyScreenText()),
            onToggleShelf: () => this._shelf.toggle(),
            openPrefs: () => this.openPreferences(),
        });
        Main.panel.addToStatusArea(this.uuid, this._indicator);

        this._shortcuts = new Shortcuts({
            settings: this._settings,
            openPrefs: () => this.openPreferences(),
            handlers: {
                'open-clipboard': () => this._togglePopup('clipboard'),
                'open-picker': () => this._togglePopup('quill'),
                'copy-screen-text': () => {
                    this._popup.close();
                    this._run(this._copyScreenText());
                },
                'paste-next': () => {
                    this._popup.close();
                    this._run(this._pasteNext());
                },
                'toggle-shelf': () => this._shelf.toggle(),
            },
        });

        this._run(this._start());
    }

    disable() {
        this._settings.disconnectObject(this);
        for (const part of [
            '_shortcuts', '_indicator', '_popup', '_caret', '_shelf', '_screenText',
            '_paster', '_monitor', '_service', '_store',
        ]) {
            this[part]?.destroy();
            this[part] = null;
        }
        clearMessages();
        this._stack = null;
        this._emoji = null;
        this._settings = null;
    }

    // Recording starts only after the saved clips are loaded, so that a copy
    // made during login is merged with them and not overwritten.
    async _start() {
        const store = this._store;
        await Promise.all([
            store.load(),
            this._emoji.load(this.dir.get_child('emoji.json')),
        ]);
        if (this._store !== store)
            return;

        this._monitor = new ClipboardMonitor({
            onClip: clip => this._record(clip).catch(e => {
                // The message could have a part of what was copied.
                console.error(`Satchel: a copy could not be saved (${e.name})`);
            }),
            isPaused: () => this._settings.get_boolean('private-mode'),
            maxBytes: this._settings.get_int('max-clip-size') * 1024 * 1024,
        });
        this._settings.connectObject('changed::max-clip-size', () => {
            this._monitor.maxBytes = this._settings.get_int('max-clip-size') * 1024 * 1024;
        }, this);
        this._paster = new Paster({monitor: this._monitor});
        this._popup.prepare();

        if (store.isDamaged) {
            tell(_('Your saved clips could not be read'),
                _('The damaged file is kept for a week in ~/.local/share/satchel.'));
        }
    }

    _togglePopup(first) {
        if (this._popup.isOpen)
            this._popup.close();
        else
            this._popup.open(first, this._caret.getAnchor());
    }

    // Failures of background work are reported once here.
    _run(promise) {
        return promise.catch(e => {
            if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED) || !this._settings)
                return;
            console.error(`Satchel: ${e.message}`);
            tell(_('Something went wrong'), e.message);
        });
    }

    async _record(content) {
        const collecting = this._stack.collecting;
        const clip = await this._store.add(content);
        if (collecting && clip)
            this._stack?.push(clip.id);
    }

    async _paste({clip, emoji, plain, copyOnly}) {
        if (emoji) {
            this._emoji.use(emoji.c);
            this._settings.set_value('emoji-usage',
                new GLib.Variant('a{sd}', this._emoji.usage));
            await this._deliver({text: emoji.c}, copyOnly);
            return;
        }

        const formats = plain ? [] : await this._store.readFormats(clip.id);
        if (formats.length === 0 && !clip.text)
            throw new Error(_('The stored image is missing'));
        this._store?.touch(clip.id);
        await this._deliver({text: clip.text, formats, plain}, copyOnly);
    }

    // Several clips, as joinClips() returns them.
    async _pasteParts(parts, clips, copyOnly) {
        // Backwards, so that they are in the same order at the top of the history.
        clips.toReversed().forEach(({id}) => this._store.touch(id));
        for (const {kind, text, clip} of parts) {
            const formats = kind === 'image' ? await this._store.readFormats(clip.id) : [];
            if (!await this._deliver(kind === 'files' ? filesContent(text) : {text, formats}, copyOnly))
                return;
        }
    }

    // From the shelf. Links alone are pasted as text.
    async _pasteUris(uris, copyOnly) {
        const text = urisToLines(uris);
        const isFiles = uris.some(uri => !/^https?:/i.test(uri));
        await this._deliver(isFiles ? filesContent(text) : {text}, this._isCopyOnly(copyOnly));
    }

    // Whether a chosen item is only copied, because of the key or the setting.
    _isCopyOnly(asked) {
        return asked || !this._settings.get_boolean('paste-directly');
    }

    // Pastes into the focused app, or only copies when asked to or when there is
    // nothing to paste into. Returns whether it was pasted.
    async _deliver(content, copyOnly = false) {
        const pasted = await this._paster?.paste({...content, clipboardOnly: copyOnly});
        if (pasted === false)
            this._confirm(_('Copied'));
        return pasted;
    }

    _confirm(message) {
        Main.osdWindowManager.showOne(global.display.get_current_monitor(),
            new Gio.ThemedIcon({name: 'edit-copy-symbolic'}), message);
    }

    async _pasteNext() {
        for (let id = this._stack.next(); id; id = this._stack.next()) {
            const clip = this._store.get(id);
            if (clip) {
                await this._paste({clip});
                return;
            }
        }
        tell(_('The paste stack is empty'));
    }

    async _applyAction(id, clip) {
        const result = applyAction(id, clip);
        if (result?.uri)
            Gio.AppInfo.launch_default_for_uri(result.uri, global.create_app_launch_context(0, -1));
        else if (result)
            await this._deliver({text: result.text}, this._isCopyOnly(result.copyOnly));
    }

    async _copyScreenText() {
        const text = await this._screenText.capture();
        if (text === null || !this._store)
            return;
        if (text === '') {
            tell(_('No text found in that area'));
            return;
        }
        if (!this._settings.get_boolean('private-mode'))
            await this._store.add({text, formats: []});
        await this._deliver({text}, true);
    }
}
