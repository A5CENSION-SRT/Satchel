// SPDX-License-Identifier: GPL-3.0-or-later

import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {gettext as _, ngettext} from 'resource:///org/gnome/shell/extensions/extension.js';

import {joinClips} from '../lib/parts.js';
import {buildIndex} from '../lib/search.js';
import {Commands} from './commands.js';
import {ConfirmView} from './confirmView.js';
import {clipTitle} from './details.js';
import {Footer} from './footer.js';
import {Frame, PANEL_FRAME} from './frame.js';
import {ImageCache} from './images.js';
import {handleKeyPress, isAlt} from './keys.js';
import {Preview} from './preview.js';
import {QrView} from './qrView.js';
import {QuillForm} from './quillForm.js';
import {ResultList} from './resultList.js';
import {findResults} from './results.js';
import {releaseShader} from './roundedImage.js';
import {SearchBox} from './searchBox.js';
import {TabBar} from './tabBar.js';
import {WarmUp} from './warmUp.js';

// Connects the parts of the popup, and keeps what is searched and in which mode.
export class Popup {
    constructor({
        store, emojiIndex, settings, onPaste, onPasteParts, onAction, onStack, onShelf, openPrefs,
    }) {
        this._store = store;
        this._emojiIndex = emojiIndex;
        this._settings = settings;
        this._onPaste = onPaste;
        this._onPasteParts = onPasteParts;
        this._onAction = onAction;
        this._onStack = onStack;
        this._onShelf = onShelf;
        this._openPrefs = openPrefs;

        this._first = 'clipboard';
        this._scope = 'all';
        this._emojiGroup = null;
        // 'search', 'filters', 'actions', 'tag' (name a clip), 'form' (Quill entry), 'qr'
        // or 'confirm'. `_subject` is the item they are about.
        this._mode = 'search';
        this._subject = null;
        this._choices = [];
        this._onConfirmed = null;
        this._savedQuery = '';
        this._isShowingDetails = false;
        this._firstFrameId = 0;
        this._warmUp = null;
        this._isWarm = false;
        this._isResizing = false;

        this._keyActions = this._createKeyActions();
        this._buildUi();
        this._applySettings();
        settings.connectObject('changed', (_settings, key) => {
            if (key !== 'emoji-usage')
                this._onSettingsChanged();
        }, this);
        this._storeId = store.connect(() => this._onStoreChanged());
    }

    _buildUi() {
        this._images = new ImageCache({store: this._store});
        const onKeyPress = event => handleKeyPress(event, this._mode, this._keyActions);
        this._createSearch(onKeyPress);
        this._createList();
        this._createOtherViews(onKeyPress);
        this._createFooter();
        this._createCommands();
        this._createFrame();
    }

    _createSearch(onKeyPress) {
        this._searchBox = new SearchBox({
            onChanged: () => this._refresh(),
            onKeyPress,
            onKeyRelease: event => {
                if (isAlt(event))
                    this._list.showBadges(false);
                return Clutter.EVENT_PROPAGATE;
            },
            onFilter: () => this._openFilters(),
        });
        this._tabBar = new TabBar({
            emojiIndex: this._emojiIndex,
            onScope: scope => this._setScope(scope),
            onGroup: group => this._setEmojiGroup(group),
        });
    }

    _createList() {
        this._list = new ResultList({
            images: this._images,
            getClips: () => this._store.clips,
            onSelect: name => this._onSelect(name),
            onClick: (button, modifiers) => this._onListClicked(button, modifiers),
        });
        this._placeholder = new St.Label({
            style_class: 'satchel-placeholder',
            x_align: Clutter.ActorAlign.CENTER,
        });
    }

    _createOtherViews(onKeyPress) {
        this._form = new QuillForm({
            store: this._store,
            onKeyPress,
            onChanged: () => this._frame.fitContent(),
        });
        this._qr = new QrView({onKeyPress, onResize: () => this._layOut()});
        this._confirmView = new ConfirmView({
            onKeyPress,
            onCancel: () => this._goBack(),
            onConfirm: () => {
                this._leaveMode();
                this._onConfirmed();
            },
        });
    }

    _createFooter() {
        this._footer = new Footer({
            onBack: () => this._goBack(),
            onUndo: () => this._commands.undo(),
            onSave: () => this._save(),
            onPaste: () => this._pasteMarked(),
            onActions: () => this._openActions(),
            onPreview: () => this._togglePreview(),
            onSettings: () => this._showSettings(),
        });
    }

    _createCommands() {
        this._commands = new Commands({
            store: this._store,
            list: this._list,
            searchBox: this._searchBox,
            footer: this._footer,
            onStack: this._onStack,
            onShelf: this._onShelf,
            popup: {
                paste: (item, options) => this._paste(item, options),
                pasteMarked: options => this._pasteMarked(options),
                runAction: (id, clip) => {
                    this.close();
                    this._onAction(id, clip);
                },
                confirm: question => this._confirm(question),
                openQr: item => this._openQr(item),
                openName: item => this._enterMode('tag', item, item.clip.tag),
                openForm: item => this._openForm(item),
                selectClip: id => this._refresh(id, 0, true),
            },
        });
    }

    _createFrame() {
        const content = new St.BoxLayout({
            style_class: 'satchel-content',
            orientation: Clutter.Orientation.VERTICAL,
        });
        for (const actor of [
            this._searchBox.actor, this._tabBar.tabs, this._tabBar.groups, this._list.actor,
            this._form.actor, this._qr.actor, this._confirmView.actor, this._placeholder,
            this._footer.actor,
        ])
            content.add_child(actor);

        this._preview = new Preview({images: this._images});
        this._frame = new Frame({
            settings: this._settings,
            content,
            preview: this._preview,
            onHidden: () => this._clear(),
            onResize: step => this._resize(step),
        });
    }

    get isOpen() {
        return this._frame.isOpen;
    }

    // `first` is what the All tab starts with: 'clipboard', or 'quill' with emoji.
    open(first, anchor) {
        this._warmUp?.stop();
        this._isWarm = true;
        this._fill(first, anchor);
        this._frame.open();
        this._searchBox.focus();
        this._firstFrameId = global.stage.connect('after-update', () => {
            this._cancelRest();
            this._list.tidy();
            this._syncPreview();
        });
    }

    _fill(first, anchor) {
        this._first = first;
        this._scope = 'all';
        this._emojiGroup = null;
        // After an emoji was inserted, Esc closes at once.
        this._hasInserted = false;
        this._isShowingDetails = false;
        this._cancelRest();
        // Hidden, it spends no time on old rows.
        this._list.actor.hide();
        this._list.clearMarks();
        this._frame.prepare(anchor);
        this._setMode('search', '');
        this._layOut();
    }

    // Draws the popup once, unseen, so that the first opening is quick.
    prepare() {
        const {x, y} = Main.layoutManager.primaryMonitor ?? {};
        if (this._isWarm || x === undefined)
            return;
        this._isWarm = true;
        buildIndex(this._store.clips);
        const steps = ['clipboard', 'quill'].map(first => () => {
            this._fill(first, {x, y, width: 1, height: 1});
            this._frame.drawUnseen();
        });
        this._warmUp = new WarmUp(steps, () => this._frame.hide());
    }

    // Shows one clip, such as a note from the shelf.
    openAt(id, anchor) {
        this.open('clipboard', anchor);
        this._refresh(id);
    }

    close() {
        this._cancelRest();
        this._frame.close();
    }

    _cancelRest() {
        if (this._firstFrameId)
            global.stage.disconnect(this._firstFrameId);
        this._firstFrameId = 0;
    }

    destroy() {
        if (!this._frame)
            return;

        this._store.disconnect(this._storeId);
        this._settings.disconnectObject(this);
        this._warmUp?.stop();
        this._cancelRest();
        this._clear();
        this._frame.destroy();
        this._frame = null;
        releaseShader();
    }

    _clear() {
        this._images.clear();
        this._list.release();
        this._preview.clear();
        this._qr.clear();
        this._form.value = '';
    }

    _applySettings() {
        this._frame.applySettings();
        this._list.configure({
            compact: this._settings.get_string('popup-density') === 'compact',
            width: this._settings.get_int('popup-width') - PANEL_FRAME,
            height: this._settings.get_int('popup-height'),
        });
        this._tabBar.setScopes(this._settings.get_strv('tabs'));
        this._isShowingHints = this._settings.get_boolean('show-key-hints');
        this._footer.setHints(this._isShowingHints);
    }

    _onSettingsChanged() {
        if (this._isResizing)
            return;
        this._applySettings();
        if (!this.isOpen)
            return;

        if (!this._tabBar.scopes.includes(this._scope))
            this._scope = 'all';
        this._refreshInPlace();
        this._layOut();
    }

    _resize(steps) {
        this._isResizing = true;
        for (const name of ['popup-width', 'popup-height']) {
            const key = this._settings.settings_schema.get_key(name);
            const [, [min, max]] = key.get_range().recursiveUnpack();
            const normal = key.get_default_value().unpack();
            const size = steps === 0 ? normal
                : this._settings.get_int(name) + steps * Math.round(normal / 10);
            this._settings.set_int(name, Math.max(min, Math.min(size, max)));
        }
        this._isResizing = false;
        this._onSettingsChanged();
    }

    _layOut() {
        this._frame.layOut(this._mode === 'qr' ? this._qr.side : 0);
        this._syncFooter();
        this._syncPreview();
    }

    _setMode(mode, text, selectedId = null) {
        const shouldLayOut = this.isOpen && [mode, this._mode].includes('qr') &&
            mode !== this._mode;
        this._mode = mode;
        this._searchBox.replaceText(text);
        this._refresh(selectedId);
        if (shouldLayOut)
            this._layOut();
    }

    _enterMode(mode, subject, text = '') {
        if (this._mode === 'search')
            this._savedQuery = this._searchBox.text;
        this._frame.turnPage(1);
        this._subject = subject;
        this._setMode(mode, text);
    }

    _leaveMode(selectedId = this._subject?.clip?.id) {
        this._frame.turnPage(-1);
        this._qr.clear();
        this._setMode('search', this._savedQuery, selectedId);
        this._searchBox.focus();
    }

    _goBack() {
        if (this._mode !== 'search')
            this._leaveMode();
        else if (this._list.marked.length > 0)
            this._list.clearMarks();
        else if (this._hasInserted)
            this.close();
        else if (this._searchBox.text)
            this._searchBox.text = '';
        else if (this._scope !== 'all')
            this._setScope('all');
        else
            this.close();
    }

    _setScope(scope) {
        const {scopes} = this._tabBar;
        const step = scopes.indexOf(scope) - scopes.indexOf(this._scope);
        this._scope = scope;
        this._refresh();
        this._list.slideIn(Math.sign(step));
    }

    // Tab wraps around, the arrows stop at the ends.
    _switchTab(step, shouldWrap = true) {
        const {scopes} = this._tabBar;
        const next = scopes.indexOf(this._scope) + step;
        if (this._tabBar.tabs.visible && (shouldWrap || scopes[next]))
            this._setScope(scopes[(next + scopes.length) % scopes.length]);
    }

    _setEmojiGroup(group) {
        const step = this._tabBar.countGroups(this._emojiGroup, group);
        this._emojiGroup = group;
        this._refresh();
        this._list.slideIn(Math.sign(step));
    }

    _onStoreChanged() {
        if (!this.isOpen)
            return;

        const subject = this._mode === 'search' ? null : this._subject?.clip;
        if (subject && !this._store.get(subject.id))
            this._leaveMode();
        else
            this._refreshInPlace();
    }

    _refresh(selectedId = null, fallback = 0, isInPlace = false) {
        const items = this._findItems();
        const mode = this._mode;
        const query = mode === 'search' ? this._searchBox.text : '';
        this._form.cancelReplacing();
        this._searchBox.sync(mode, this._scope);
        this._tabBar.sync({
            visible: mode === 'search',
            scope: this._scope,
            showGroups: mode === 'search' && this._scope === 'emoji' && !query,
            group: this._emojiGroup,
        });
        this._form.actor.visible = mode === 'form';
        this._qr.actor.visible = mode === 'qr';
        this._confirmView.actor.visible = mode === 'confirm';
        this._placeholder.visible = items.length === 0 && !['form', 'qr', 'confirm'].includes(mode);
        this._placeholder.text = this._getEmptyText();

        this._list.setItems(items, {query, selectedId, fallback, inPlace: isInPlace});
        this._list.actor.visible = items.length > 0;
        this._frame.fitContent();
    }

    _refreshInPlace() {
        this._refresh(this._list.item?.clip?.id, Math.max(0, this._list.selected), true);
    }

    _findItems() {
        const query = this._searchBox.text.trim();
        switch (this._mode) {
        case 'form':
        case 'qr':
        case 'confirm':
            return [];
        case 'tag':
            return [{type: 'clip', clip: this._subject.clip}];
        case 'actions':
        case 'filters':
            return this._choices.filter(
                ({action}) => action.label.toLowerCase().includes(query.toLowerCase()));
        default:
            return findResults({
                query,
                words: this._searchBox.words,
                scope: this._scope,
                group: this._emojiGroup,
                first: this._first,
                tabs: this._tabBar.scopes,
                store: this._store,
                emojiIndex: this._emojiIndex,
                onNewQuill: name => this._openForm(null, name),
                onKeepNote: () => this._keepNote(),
            });
        }
    }

    _getEmptyText() {
        if (this._searchBox.text || this._mode !== 'search' || this._scope === 'emoji')
            return _('No results');
        if (this._settings.get_boolean('private-mode'))
            return _('Private mode is on, so copies are not recorded');
        return _('Things you copy appear here');
    }

    // Once a clip is marked, a plain click marks others.
    _onListClicked(button, {shift, ctrl}) {
        const canMark = this._list.item.clip && this._mode === 'search';
        if (button === Clutter.BUTTON_SECONDARY)
            this._openActions();
        else if (canMark && shift)
            this._list.markRange();
        else if (canMark && (ctrl || this._list.marked.length > 0))
            this._list.toggleMark();
        else
            this._activate();
    }

    _onSelect(name) {
        this._syncFooter();
        this._syncPreview();
        // Screen readers have to be told, as the focus stays in the search box.
        if (this.isOpen && name) {
            const text = this._list.marked.length > 0 ? `${name}, ${this._getStatus()}` : name;
            this._frame.actor.get_accessible().emit('notification', text, Atk.Live.POLITE);
        }
    }

    _syncFooter() {
        const {item} = this._list;
        this._footer.sync({
            mode: this._mode,
            hasActions: Boolean(item?.clip || item?.emoji),
            hasMarks: this._list.marked.length > 0,
            canUndo: this._store.canUndo,
            hasPreview: this._frame.hasCard,
            status: this._getStatus(item),
        });
    }

    _getStatus(item) {
        const marks = this._mode === 'search' ? this._list.marked.length : 0;
        if (marks > 0)
            return ngettext('%d selected', '%d selected', marks).format(marks);
        if (this._mode === 'actions')
            return this._subject.emoji?.n ?? clipTitle(this._subject.clip);
        if (this._mode === 'search' && item?.emoji)
            return item.emoji.n;
        if (!this._isShowingHints)
            return '';
        if (this._mode === 'form')
            return _('Enter to save, Shift+Enter for a new line');
        if (this._mode === 'tag')
            return _('Enter to save');
        if (!item?.clip)
            return '';
        return this._settings.get_boolean('paste-directly')
            ? _('Enter to paste') : _('Enter to copy');
    }

    _syncPreview() {
        if (!this.isOpen || this._firstFrameId)
            return;
        const {item} = this._list;
        const isWanted = this._mode === 'search' && this._frame.hasCard &&
            (this._isShowingDetails ? item?.clip || item?.emoji : item?.clip && this._list.isCut);
        if (isWanted) {
            this._preview.show(item, this._searchBox.text, this._isShowingDetails);
            this._frame.showCard(this._list.selectedY);
        } else {
            this._frame.hideCard(this._mode === 'search');
        }
    }

    // From the usual preview to all details, and then to none.
    _togglePreview() {
        this._isShowingDetails = !this._isShowingDetails;
        this._settings.set_boolean('show-preview', this._isShowingDetails);
        this._syncPreview();
    }

    _openChoices(mode, choices) {
        // Runs back in the list, with the same item selected.
        this._choices = choices.map(choice => ({
            type: 'action',
            action: {
                ...choice,
                run: () => {
                    this._leaveMode();
                    choice.run();
                },
            },
        }));
        this._enterMode(mode, this._list.item);
    }

    _openFilters() {
        this._openChoices('filters', this._searchBox.getFilterChoices(text => {
            this._scope = 'all';
            this._searchBox.text = text;
        }));
    }

    _openActions() {
        const commands = this._commands.getAll();
        if (this._mode === 'search' && commands.length > 0)
            this._openChoices('actions', [...this._commands.getSmart(), ...commands]);
    }

    _createKeyActions() {
        return {
            goBack: () => this._goBack(),
            activate: plain => this._activate(plain),
            quickPick: (index, plain) => {
                if (!this._list.items[index])
                    return;
                this._list.select(index);
                if (this._list.marked.length > 0)
                    this._list.toggleMark();
                else
                    this._activate(plain);
            },
            showNumbers: isVisible => this._list.showBadges(isVisible),
            moveLines: step => this._list.moveLines(step),
            extendMarks: step => this._list.extendMarks(step),
            moveSideways: step => this._moveSideways(step),
            scrollPreview: pages => this._preview.scrollPages(pages),
            switchTab: step => this._switchTab(step),
            switchEmojiGroup: step => {
                if (this._tabBar.groups.visible)
                    this._setEmojiGroup(this._tabBar.groupBeside(this._emojiGroup, step));
            },
            resize: steps => this._resize(steps),
            reorder: step => this._commands.reorder(step),
            remove: () => {
                if (this._searchBox.text || !this._list.item?.clip)
                    return false;
                this._commands.remove();
                return true;
            },
            runCommand: key => {
                const command = this._commands.getAll().find(other => other.key === key);
                command?.run();
                return Boolean(command);
            },
            undo: () => this._commands.undo(),
            clearHistory: () => this._commands.clearHistory(),
            keepNote: () => this._keepNote(),
            newQuill: () => {
                if (this._tabBar.scopes.includes('quill'))
                    this._openForm();
            },
            saveForm: shift => {
                if (shift && this._form.isFocused)
                    return false;
                this._save();
                return true;
            },
            switchField: () => (this._form.isFocused ? this._searchBox : this._form).focus(),
            switchButton: () => this._confirmView.switchButton(),
            openActions: () => this._openActions(),
            openFilters: () => this._openFilters(),
            togglePreview: () => this._togglePreview(),
            showSettings: () => this._showSettings(),
        };
    }

    _activate(plain) {
        const {item} = this._list;
        if (this._mode === 'tag')
            this._save();
        else if (item?.type === 'action')
            item.action.run();
        else if (this._list.marked.length > 0)
            this._pasteMarked({plain});
        else if (item)
            this._paste(item, {plain});
    }

    _paste({clip, emoji}, {plain = false, copyOnly = false}) {
        if (emoji && !plain && !copyOnly && this._settings.get_boolean('paste-directly')) {
            this._insertEmoji(emoji).catch(logError);
            return;
        }
        this.close();
        // An image has no plain text to fall back to.
        this._onPaste({clip, emoji, plain: plain && clip?.kind !== 'image', copyOnly});
    }

    // The clipboard has room for one part only.
    _pasteMarked({plain = false, copyOnly = false} = {}) {
        const {marked} = this._list;
        const parts = joinClips(marked, plain);
        const isCopyOnly = copyOnly || !this._settings.get_boolean('paste-directly');
        if (isCopyOnly && parts.length > 1) {
            this._footer.setWarning(_('Different kinds of items can’t be copied together'));
            this._frame.fitContent();
            return;
        }
        this.close();
        this._onPasteParts(parts, marked, isCopyOnly);
    }

    // The popup stays open for more emoji. The next letters replace the search.
    async _insertEmoji(emoji) {
        const isOpen = await this._frame.lendKeyboard(
            () => this._onPaste({emoji, plain: false, copyOnly: false}));
        if (!isOpen)
            return;
        this._hasInserted = true;
        this._searchBox.focus();
        this._searchBox.selectAll();
        this._footer.setMessage(_('Inserted %s, Esc when done').format(emoji.c));
    }

    // Moves along emoji, and to the next tab at the end of a row. With a query, the keys
    // edit it, until Right is pressed at its end.
    _moveSideways(step) {
        if (this._mode !== 'search')
            return false;
        const isEmoji = this._list.item?.type === 'emoji';
        const isAtEdge = !isEmoji || (step < 0 ? this._list.isAtLineStart : this._list.isAtLineEnd);
        if (this._searchBox.text) {
            if (!isEmoji || !this._searchBox.isCursorAtEnd || (step < 0 && isAtEdge))
                return false;
            this._list.moveInGrid(step);
        } else if (isAtEdge) {
            this._switchTab(step, false);
        } else {
            this._list.moveInGrid(step);
        }
        return true;
    }

    _openQr(item) {
        this._enterMode('qr', item);
        this._qr.actor.grab_key_focus();
        this._qr.show(item.clip.text, clipTitle(item.clip),
            this._settings.get_int('popup-width') - PANEL_FRAME).catch(logError);
    }

    _confirm({run, ...question}) {
        this._onConfirmed = run;
        this._enterMode('confirm', this._list.item);
        this._confirmView.ask(question);
        this._frame.fitContent();
    }

    _showSettings() {
        this.close();
        this._openPrefs();
    }

    _keepNote() {
        const text = this._searchBox.words;
        if (text)
            this._addNote(text).catch(logError);
    }

    async _addNote(text) {
        const clip = await this._store.addNote(text);
        if (!this.isOpen || this._mode !== 'search')
            return;
        this._setMode('search', '', clip.id);
        this._footer.setMessage(_('Note saved'));
    }

    // Without an item, it makes a new entry named after the search.
    _openForm(item = null, name = item?.clip.tag ?? this._searchBox.words) {
        this._form.value = item?.clip.text ?? '';
        this._enterMode('form', item, name);
        if (name && !item)
            this._form.focus();
    }

    _save() {
        const name = this._searchBox.text.trim();
        const inForm = this._mode === 'form';
        const text = inForm ? this._form.value : null;
        const clip = this._subject?.clip;
        if (inForm && !name) {
            this._searchBox.focus();
        } else if (inForm && !text.trim()) {
            this._form.focus();
        } else if (name && this._form.mustConfirm(name, clip)) {
            this._footer.setWarning(_('Name is taken. Enter again replaces that entry.'));
            this._frame.fitContent();
        } else if (clip) {
            this._form.rename(clip, name, text);
            this._leaveMode(clip.id);
            this._footer.setMessage(_('Saved to Quill'));
        } else {
            this._addQuill(name, text).catch(logError);
        }
    }

    async _addQuill(name, text) {
        const clip = await this._form.add(name, text);
        if (this.isOpen && this._mode === 'form')
            this._leaveMode(clip.id);
    }
}
