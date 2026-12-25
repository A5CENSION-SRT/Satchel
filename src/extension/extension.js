// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {applyAction} from './lib/actions.js';
import {EmojiIndex} from './lib/emoji.js';
import {getNoteId, toNoteUri} from './lib/noteUri.js';
import {joinClips, linesToUris, urisToLines} from './lib/parts.js';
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

// `text` has one path per line.
function createFilesContent(text) {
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
            onPaste: (uris, copyOnly) => this._reportFailure(this._pasteUris(uris, copyOnly)),
            onNote: text => this._reportFailure(this._putTextOnShelf(text)),
            onOpenNote: id => this._popup.openAt(id, this._caret.getAnchor()),
            onCount: count => this._indicator?.setShelfCount(count),
        });
        this._notesId = this._store.connect(() => this._syncNotes());
        this._popup = new Popup({
            store: this._store,
            emojiIndex: this._emoji,
            settings: this._settings,
            onPaste: request => this._reportFailure(this._paste({
                ...request,
                copyOnly: this._isCopyOnly(request.copyOnly),
            })),
            onPasteParts: (parts, clips, copyOnly) =>
                this._reportFailure(this._pasteParts(parts, clips, copyOnly)),
            onAction: (id, clip) => this._reportFailure(this._applyAction(id, clip)),
            onStack: clip => this._stack.push(clip.id),
            onShelf: clips => this._reportFailure(this._putOnShelf(clips)),
            openPrefs: () => this.openPreferences(),
        });
        this._indicator = new Indicator({
            settings: this._settings,
            stack: this._stack,
            onOpen: () => this._popup.open('clipboard', this._caret.getAnchor()),
            onCopyScreenText: () => this._reportFailure(this._copyScreenText()),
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
                    this._reportFailure(this._copyScreenText());
                },
                'paste-next': () => {
                    this._popup.close();
                    this._reportFailure(this._pasteNext());
                },
                'toggle-shelf': () => this._shelf.toggle(),
            },
        });

        this._reportFailure(this._start());
    }

    disable() {
        this._settings.disconnectObject(this);
        this._store.disconnect(this._notesId);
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

    // Recording waits for the saved clips to load, so a copy made at login is not overwritten.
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
                tell(_('A copy could not be saved'));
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

    _togglePopup(tab) {
        if (this._popup.isOpen)
            this._popup.close();
        else
            this._popup.open(tab, this._caret.getAnchor());
    }

    _reportFailure(promise) {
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

    // `parts` comes from joinClips().
    async _pasteParts(parts, clips, copyOnly) {
        // Backwards, so that they keep their order at the top of the history.
        clips.toReversed().forEach(({id}) => this._store.touch(id));
        for (const {kind, text, clip} of parts) {
            const formats = kind === 'image' ? await this._store.readFormats(clip.id) : [];
            const content = kind === 'files' ? createFilesContent(text) : {text, formats};
            if (!await this._deliver(content, copyOnly))
                return;
        }
    }

    async _pasteUris(uris, copyOnly) {
        const items = uris.map(uri => this._toClip(uri)).filter(item => item);
        const isCopyOnly = this._isCopyOnly(copyOnly);
        const parts = joinClips(items);
        // The clipboard has room for one part, so different kinds are copied as text.
        await this._pasteParts(isCopyOnly && parts.length > 1 ? joinClips(items, true) : parts,
            [], isCopyOnly);
    }

    // An item of the shelf as joinClips() takes it, or null for a note that is gone.
    _toClip(uri) {
        const noteId = getNoteId(uri);
        if (noteId)
            return this._store.get(noteId);
        const isLink = /^https?:/i.test(uri);
        return {kind: isLink ? 'link' : 'files', text: urisToLines([uri])};
    }

    _syncNotes() {
        const notes = this._store.clips.filter(({note}) => note);
        this._shelf.setNotes(notes.map(({id, text}) => ({id, text})));
    }

    async _putTextOnShelf(text) {
        const {id} = await this._store.addNote(text);
        this._shelf?.put({uris: [toNoteUri(id)]});
    }

    // Texts become quick notes, as the shelf keeps no text of its own.
    async _putOnShelf(clips) {
        for (const {id, kind, text, formats} of clips) {
            if (kind === 'files') {
                this._shelf.put({uris: linesToUris(text)});
            } else if (kind === 'link') {
                this._shelf.put({uris: [text.trim()]});
            } else if (kind === 'image') {
                const {mime} = formats.find(format => format.mime.startsWith('image/'));
                this._shelf.put({images: [{path: this._store.blobPath(id, 'image/'), mime}]});
            } else {
                await this._putTextOnShelf(text);
            }
        }
    }

    _isCopyOnly(asked) {
        return asked || !this._settings.get_boolean('paste-directly');
    }

    // Returns false when the content was only copied.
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
