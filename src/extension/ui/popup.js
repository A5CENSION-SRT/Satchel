// SPDX-License-Identifier: GPL-3.0-or-later

import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Mtk from 'gi://Mtk';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {actionsFor} from '../lib/actions.js';
import {search} from '../lib/search.js';
import {ValueField} from './quillForm.js';
import {ResultList} from './resultList.js';
import {describeClip} from './rows.js';
import {TabBar} from './tabBar.js';

const ANCHOR_GAP = 6;
const LINES_PER_PAGE = 5;
const MAX_RESULTS = 3000;
// Longer texts are neither transformed nor edited here, as that would block
// the Shell for too long.
const MAX_EDITABLE = 20000;

// From stylesheet.css: padding and border of the popup, the list's own
// padding, the least height of the parts around the list, and the size of an
// emoji cell and of a compact row.
const FRAME = 14;
const LIST_PADDING = 12;
const OTHER_HEIGHT = 80;
const EMOJI_SIZE = 39;
const COMPACT_ROW_HEIGHT = 28;

const ENTER_KEYS = [Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_ISO_Enter];
const TAB_KEYS = [Clutter.KEY_Tab, Clutter.KEY_ISO_Left_Tab];

export class Popup {
    constructor({store, emojiIndex, settings, onPaste, onAction, onStack, openPrefs}) {
        this._store = store;
        this._emojiIndex = emojiIndex;
        this._settings = settings;
        this._onPaste = onPaste;
        this._onAction = onAction;
        this._onStack = onStack;
        this._openPrefs = openPrefs;

        this._grab = null;
        this._anchor = null;
        this._opened = 'clipboard';
        this._scope = 'all';
        this._emojiGroup = null;
        // 'search', or one of these for the item in `_subject`: 'actions',
        // 'tag' (name a clip) and 'form' (Quill entry, new without a subject).
        this._mode = 'search';
        this._subject = null;
        this._actions = [];
        this._savedQuery = '';

        this._buildUi();
        this._applySettings();
        settings.connectObject('changed', () => this._onSettingsChanged(), this);
        this._storeId = store.connect(() => this._onStoreChanged());
        Main.layoutManager.connectObject('monitors-changed', () => this.close(), this);
    }

    _buildUi() {
        this.actor = new St.Widget({
            style_class: 'popup-menu',
            layout_manager: new Clutter.BinLayout(),
            reactive: true,
            visible: false,
            accessible_role: Atk.Role.DIALOG,
            accessible_name: 'Satchel',
        });
        this.actor.connect('captured-event', (_actor, event) => this._onCapturedEvent(event));

        this._content = new St.BoxLayout({
            style_class: 'popup-menu-content satchel-popup',
            orientation: Clutter.Orientation.VERTICAL,
        });
        this.actor.add_child(this._content);

        this._entry = new St.Entry({
            style_class: 'satchel-entry',
            primary_icon: new St.Icon({style_class: 'satchel-entry-icon'}),
            x_expand: true,
        });
        this._text = this._entry.clutter_text;
        this._text.connect('key-press-event', (_actor, event) => this._onKeyPress(event));
        this._textChangedId = this._text.connect('text-changed', () => this._refresh());
        this._content.add_child(this._entry);

        this._tabBar = new TabBar({
            emojiIndex: this._emojiIndex,
            // A second click on the chosen tab searches everything again.
            onScope: scope => this._setScope(this._scope === scope ? 'all' : scope),
            onGroup: group => this._setEmojiGroup(group),
        });
        this._content.add_child(this._tabBar.tabs);
        this._content.add_child(this._tabBar.groups);

        this._list = new ResultList({
            store: this._store,
            onSelect: () => this._syncFooter(),
            onClick: button => {
                if (button === Clutter.BUTTON_SECONDARY)
                    this._openActions();
                else
                    this._activate(this._isShiftPressed());
            },
        });
        this._content.add_child(this._list.actor);

        this._value = new ValueField({onKeyPress: event => this._onKeyPress(event)});
        this._content.add_child(this._value.actor);

        this._placeholder = new St.Label({
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            y_expand: true,
        });
        this._content.add_child(this._placeholder);

        this._content.add_child(this._createFooter());
        Main.uiGroup.add_child(this.actor);
    }

    _createFooter() {
        const footer = new St.BoxLayout({style_class: 'satchel-footer'});
        this._status = new St.Label({
            style_class: 'satchel-subtitle',
            opacity: 170,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._status.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        footer.add_child(this._status);

        const addButton = (params, onClicked) => {
            const button = new St.Button({
                style_class: 'satchel-button',
                y_align: Clutter.ActorAlign.CENTER,
                ...params,
            });
            button.connect('clicked', onClicked);
            footer.add_child(button);
            return button;
        };
        this._backButton = addButton({label: _('Back')}, () => this._goBack());
        this._saveButton = addButton({label: _('Save')}, () => this._save());
        this._actionsButton = addButton({}, () => this._openActions());
        this._settingsButton = addButton({
            icon_name: 'preferences-system-symbolic',
            accessible_name: _('Settings'),
        }, () => this._showSettings());
        return footer;
    }

    get isOpen() {
        return this._grab !== null;
    }

    open(first, anchor) {
        const {scopes} = this._tabBar;
        const wanted = first === 'quill' ? ['quill', 'emoji'] : ['clipboard'];
        this._opened = wanted.find(scope => scopes.includes(scope)) ?? scopes[0];
        this._scope = 'all';
        this._emojiGroup = null;
        this._anchor = this._chooseAnchor(anchor);
        this._setMode('search', '');

        this._place();
        this.actor.show();
        Main.uiGroup.set_child_above_sibling(this.actor, null);
        if (!this._grab)
            this._grab = Main.pushModal(this.actor, {actionMode: Shell.ActionMode.POPUP});
        this._entry.grab_key_focus();
    }

    close() {
        if (!this._grab)
            return;

        const grab = this._grab;
        this._grab = null;
        Main.popModal(grab);
        this.actor.hide();
        this._list.clear();
        this._value.text.text = '';
    }

    destroy() {
        if (!this.actor)
            return;

        this.close();
        this._store.disconnect(this._storeId);
        this._settings.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this.actor.destroy();
        this.actor = null;
    }

    // Settings and position

    _applySettings() {
        const width = this._settings.get_int('popup-width');
        const height = this._settings.get_int('popup-height');
        this._content.style = `width: ${width - FRAME}px; height: ${height - FRAME}px;`;
        const compact = this._settings.get_string('popup-density') === 'compact';
        this._list.columns = Math.floor((width - FRAME - LIST_PADDING) / EMOJI_SIZE);
        this._list.batch = Math.ceil((height - OTHER_HEIGHT) /
            (compact ? COMPACT_ROW_HEIGHT : EMOJI_SIZE));

        const style = this._settings.get_string('popup-style');
        this.actor.style_class = [
            'popup-menu',
            style === 'system' ? '' : `satchel-${style}`,
            compact ? 'satchel-compact' : '',
        ].join(' ');

        this._tabBar.setScopes(this._settings.get_strv('tabs'));
        this._showHints = this._settings.get_boolean('show-key-hints');
        this._actionsButton.label = this._showHints ? _('Actions  Ctrl+K') : _('Actions');
    }

    _onSettingsChanged() {
        this._applySettings();
        if (!this.isOpen)
            return;

        const {scopes} = this._tabBar;
        if (!scopes.includes(this._opened))
            this._opened = scopes[0];
        if (!scopes.includes(this._scope))
            this._scope = 'all';
        this._refreshInPlace();
        this._place();
    }

    _chooseAnchor(anchor) {
        if (this._settings.get_string('popup-position') !== 'pointer')
            return anchor;
        const [x, y] = global.get_pointer();
        return {x, y, width: 1, height: 1};
    }

    _place() {
        const {x, y, width, height} = this._anchor;
        const monitor = global.display.get_monitor_index_for_rect(new Mtk.Rectangle({
            x: Math.round(x),
            y: Math.round(y),
            width: Math.max(1, Math.round(width)),
            height: Math.max(1, Math.round(height)),
        }));
        const area = Main.layoutManager.getWorkAreaForMonitor(
            monitor < 0 ? Main.layoutManager.primaryIndex : monitor);

        this.actor.set_size(-1, -1);
        const [, , naturalWidth, naturalHeight] = this.actor.get_preferred_size();
        const popupWidth = Math.min(naturalWidth, area.width);
        const popupHeight = Math.min(naturalHeight, area.height);
        this.actor.set_size(popupWidth, popupHeight);

        let left = x;
        let top = y + height + ANCHOR_GAP;
        if (this._settings.get_string('popup-position') === 'center') {
            left = area.x + (area.width - popupWidth) / 2;
            top = area.y + (area.height - popupHeight) / 2;
        } else if (top + popupHeight > area.y + area.height) {
            const above = y - ANCHOR_GAP - popupHeight;
            top = above >= area.y ? above : area.y + area.height - popupHeight;
        }

        this.actor.set_position(
            Math.round(Math.max(area.x, Math.min(left, area.x + area.width - popupWidth))),
            Math.round(Math.max(area.y, top)));
    }

    // State

    _setMode(mode, text, selectedId = null) {
        this._mode = mode;
        this._text.block_signal_handler(this._textChangedId);
        this._text.text = text;
        this._text.unblock_signal_handler(this._textChangedId);
        this._refresh(selectedId);
    }

    _enterMode(mode, subject, text = '') {
        if (this._mode === 'search')
            this._savedQuery = this._text.text;
        this._subject = subject;
        this._setMode(mode, text);
    }

    _leaveMode(selectedId = this._subject?.clip?.id) {
        this._setMode('search', this._savedQuery, selectedId);
        this._entry.grab_key_focus();
    }

    _goBack() {
        if (this._mode !== 'search')
            this._leaveMode();
        else if (this._text.text)
            this._text.text = '';
        else if (this._scope !== 'all')
            this._setScope('all');
        else
            this.close();
    }

    _setScope(scope) {
        this._scope = scope;
        this._refresh();
    }

    _cycleTab(step) {
        const {scopes} = this._tabBar;
        const current = scopes.indexOf(this._scope === 'all' ? this._opened : this._scope);
        this._setScope(scopes[(current + step + scopes.length) % scopes.length]);
    }

    _setEmojiGroup(group) {
        this._emojiGroup = group;
        this._refresh();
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

    // Contents

    _refresh(selectedId = null, fallback = 0) {
        const items = this._findItems();
        this._syncControls(items.length === 0);
        this._list.setItems(items, selectedId, fallback);
    }

    _refreshInPlace() {
        this._refresh(this._list.item?.clip?.id, Math.max(0, this._list.selected));
    }

    _findItems() {
        const query = this._text.text.trim();
        switch (this._mode) {
        case 'form':
            return [];
        case 'tag':
            return [{type: 'clip', clip: this._subject.clip}];
        case 'actions':
            return this._actions.filter(
                ({action}) => action.label.toLowerCase().includes(query.toLowerCase()));
        default:
            return this._search(query);
        }
    }

    _search(query) {
        const hasQuill = this._tabBar.scopes.includes('quill');

        if (this._scope === 'emoji' && !query && this._emojiGroup !== null)
            return this._emojiIndex.list(this._emojiGroup).map(emoji => ({type: 'emoji', emoji}));

        // Without a query, only Quill is followed by something else.
        const scope = this._scope === 'all' && !query && this._opened !== 'quill'
            ? this._opened : this._scope;
        const items = search({
            query,
            scope,
            first: this._opened === 'clipboard' ? 'clipboard' : 'quill',
            clips: this._store.clips,
            emoji: this._emojiIndex,
            limit: MAX_RESULTS,
            tabs: this._tabBar.scopes,
        });

        const offerNew = query
            ? ['all', 'quill'].includes(scope) && !items.some(({type}) => type === 'quill')
            : scope === 'quill';
        if (hasQuill && offerNew) {
            items.push({
                type: 'action',
                action: {
                    label: _('New Quill entry'),
                    icon: 'list-add-symbolic',
                    shortcut: this._showHints ? _('Ctrl+N') : '',
                    run: () => this._openForm(),
                },
            });
        }
        return items;
    }

    _syncControls(empty) {
        const searching = this._mode === 'search';
        this._tabBar.sync({
            visible: searching,
            scope: this._scope,
            opened: this._opened,
            showGroups: searching && this._scope === 'emoji' && !this._text.text,
            group: this._emojiGroup,
        });

        const [hint, icon] = this._getEntryHint();
        this._entry.hint_text = hint;
        this._entry.accessible_name = hint;
        this._entry.primary_icon.icon_name = icon;

        const editing = this._mode === 'form';
        this._value.actor.visible = editing;
        this._list.actor.visible = !empty;
        this._placeholder.visible = empty && !editing;
        this._placeholder.text = this._getEmptyText();

        this._backButton.visible = !searching;
        this._saveButton.visible = editing || this._mode === 'tag';
        this._settingsButton.visible = searching;
    }

    _getEntryHint() {
        if (this._mode === 'tag' || this._mode === 'form')
            return [_('Name'), 'user-bookmarks-symbolic'];
        if (this._mode === 'actions')
            return [_('Search actions'), 'edit-find-symbolic'];

        const hints = {
            all: _('Search everything'),
            clipboard: _('Search Clipboard'),
            quill: _('Search Quill'),
            emoji: _('Search Emoji'),
        };
        return [hints[this._scope], 'edit-find-symbolic'];
    }

    _getEmptyText() {
        if (this._text.text || this._mode !== 'search' || this._scope === 'emoji')
            return _('No results');
        if (this._settings.get_boolean('private-mode'))
            return _('Private mode is on, so copies are not recorded');
        return _('Things you copy appear here');
    }

    _syncFooter(message = null) {
        const {item} = this._list;
        this._actionsButton.visible = this._mode === 'search' &&
            Boolean(item?.clip || item?.emoji);
        this._status.text = message ?? this._getStatus(item);
    }

    _getStatus(item) {
        if (this._mode === 'actions')
            return this._subject.emoji?.n ?? describeClip(this._subject.clip)[0];
        if (this._mode === 'search' && item?.emoji)
            return item.emoji.n;
        if (!this._showHints)
            return '';
        if (this._mode === 'form')
            return _('Enter to save, Shift+Enter for a new line');
        if (this._mode === 'tag')
            return _('Enter to save');
        return item?.clip ? _('Enter to paste') : '';
    }

    // Actions

    _openActions() {
        const {item} = this._list;
        if (this._mode !== 'search' || !(item?.clip || item?.emoji))
            return;

        this._actions = this._createActions(item).map(action => ({type: 'action', action}));
        this._enterMode('actions', item);
    }

    _createActions(item) {
        const {clip} = item;
        const copy = {
            label: _('Copy'),
            icon: 'edit-copy-symbolic',
            shortcut: _('Ctrl+C'),
            run: () => this._paste(item, {copyOnly: true}),
        };
        if (!clip)
            return [copy];

        // Runs back in the list, with the clip selected.
        const inList = callback => () => {
            this._leaveMode();
            callback();
        };
        const smart = clip.text.length > MAX_EDITABLE ? [] : actionsFor(clip);
        const actions = smart.map(({id, label, icon}) => ({
            label: _(label),
            icon,
            run: () => {
                this.close();
                this._onAction(id, clip);
            },
        }));
        if (clip.text) {
            actions.push({
                label: _('Paste as plain text'),
                icon: 'edit-paste-symbolic',
                shortcut: _('Shift+Enter'),
                run: () => this._paste(item, {plain: true}),
            });
        }
        actions.push(copy, {
            label: clip.pinned ? _('Unpin') : _('Pin'),
            icon: 'view-pin-symbolic',
            shortcut: _('Ctrl+P'),
            run: inList(() => this._togglePin(clip)),
        }, {
            label: clip.tag ? _('Rename') : _('Save to Quill'),
            icon: 'user-bookmarks-symbolic',
            shortcut: _('Ctrl+T'),
            run: () => this._enterMode('tag', item, clip.tag),
        });
        if (this._canEdit(clip)) {
            actions.push({
                label: _('Edit'),
                icon: 'document-edit-symbolic',
                shortcut: _('Ctrl+E'),
                run: () => this._openForm(item),
            });
        }
        actions.push({
            label: _('Add to paste stack'),
            icon: 'list-add-symbolic',
            shortcut: _('Ctrl+Space'),
            run: inList(() => this._addToStack(clip)),
        });
        if (this._findNeighbour(-1)) {
            actions.push({
                label: _('Move up'),
                icon: 'go-up-symbolic',
                shortcut: _('Alt+Up'),
                run: inList(() => this._reorder(-1)),
            });
        }
        if (this._findNeighbour(1)) {
            actions.push({
                label: _('Move down'),
                icon: 'go-down-symbolic',
                shortcut: _('Alt+Down'),
                run: inList(() => this._reorder(1)),
            });
        }
        actions.push({
            label: _('Remove'),
            icon: 'user-trash-symbolic',
            shortcut: _('Delete'),
            run: inList(() => this._store.remove(clip.id)),
        });
        return actions;
    }

    _activate(plain) {
        const {item} = this._list;
        if (this._mode === 'tag')
            this._save();
        else if (item?.type === 'action')
            item.action.run();
        else if (item)
            this._paste(item, {plain});
    }

    _paste({clip, emoji}, {plain = false, copyOnly = false}) {
        this.close();
        // An image has no plain text to fall back to.
        this._onPaste({clip, emoji, plain: plain && clip?.kind !== 'image', copyOnly});
    }

    _togglePin(clip) {
        this._store.setPinned(clip.id, !clip.pinned);
    }

    _addToStack(clip) {
        this._onStack(clip);
        this._syncFooter(_('Added to the paste stack'));
    }

    // The clip to trade places with. The order can only be changed in the
    // unfiltered list, and pinned clips stay above the others.
    _findNeighbour(step) {
        const {items, selected, item} = this._list;
        const neighbour = items[selected + step]?.clip;
        if (this._text.text || !neighbour || neighbour.pinned !== item.clip?.pinned)
            return null;
        return neighbour;
    }

    _reorder(step) {
        const neighbour = this._findNeighbour(step);
        if (!neighbour)
            return;
        // The Quill list leaves out clips, so this can be more than one step.
        const {clip} = this._list.item;
        const {clips} = this._store;
        this._store.move(clip.id, clips.indexOf(neighbour) - clips.indexOf(clip));
    }

    _showSettings() {
        this.close();
        this._openPrefs();
    }

    // Quill entries

    _canEdit(clip) {
        return clip.tag !== '' && clip.text !== '' && clip.text.length <= MAX_EDITABLE;
    }

    // Without an item, the form makes a new entry named after the query.
    _openForm(item = null) {
        this._value.text.text = item?.clip.text ?? '';
        this._enterMode('form', item, item?.clip.tag ?? this._text.text.trim());
    }

    _save() {
        const name = this._text.text.trim();
        if (this._mode === 'tag') {
            const {id} = this._subject.clip;
            this._leaveMode();
            this._store.setTag(id, name);
            return;
        }

        const value = this._value.text.text;
        if (!name) {
            this._entry.grab_key_focus();
        } else if (!value.trim()) {
            this._value.focus();
        } else if (this._subject) {
            const {id} = this._subject.clip;
            this._leaveMode();
            this._store.setTag(id, name);
            this._store.setText(id, value);
        } else {
            this._addQuill(name, value).catch(logError);
        }
    }

    async _addQuill(name, value) {
        const clip = await this._store.addQuill(name, value);
        if (this.isOpen && this._mode === 'form')
            this._leaveMode(clip.id);
    }

    // Input

    _isShiftPressed() {
        const [, , modifiers] = global.get_pointer();
        return (modifiers & Clutter.ModifierType.SHIFT_MASK) !== 0;
    }

    _onCapturedEvent(event) {
        const type = event.type();
        if ((type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.TOUCH_BEGIN) &&
            !this.actor.contains(global.stage.get_event_actor(event))) {
            this.close();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _onKeyPress(event) {
        // Letters reach the entry only after a round trip through IBus. Enter has
        // to take the same way, or it would overtake the last letters typed.
        // The Shell sends the event again when the input method did not use it.
        const fromInputMethod =
            (event.get_flags() & Clutter.EventFlags.FLAG_INPUT_METHOD) !== 0;
        if (Main.inputMethod._context && !fromInputMethod)
            return Clutter.EVENT_PROPAGATE;

        const symbol = event.get_key_symbol();
        const state = event.get_state();
        const ctrl = (state & Clutter.ModifierType.CONTROL_MASK) !== 0;
        const alt = (state & Clutter.ModifierType.MOD1_MASK) !== 0;
        const shift = (state & Clutter.ModifierType.SHIFT_MASK) !== 0;

        let handled;
        if (symbol === Clutter.KEY_Escape) {
            this._goBack();
            handled = true;
        } else if (this._mode === 'form') {
            handled = this._handleFormKey(symbol, shift);
        } else if (this._mode === 'search' && ctrl) {
            handled = this._handleControlKey(symbol);
        } else {
            handled = this._handleListKey(symbol, alt, shift);
        }
        return handled ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
    }

    _handleFormKey(symbol, shift) {
        const inValue = this._value.text.has_key_focus();
        if (ENTER_KEYS.includes(symbol)) {
            if (inValue && shift)
                return false;
            this._save();
            return true;
        }
        if (TAB_KEYS.includes(symbol) || (symbol === Clutter.KEY_Down && !inValue)) {
            if (inValue)
                this._entry.grab_key_focus();
            else
                this._value.focus();
            return true;
        }
        return false;
    }

    _handleListKey(symbol, alt, shift) {
        const searching = this._mode === 'search';
        if (ENTER_KEYS.includes(symbol)) {
            this._activate(shift);
            return true;
        }
        if (TAB_KEYS.includes(symbol)) {
            if (searching)
                this._cycleTab(shift ? -1 : 1);
            return true;
        }

        switch (symbol) {
        case Clutter.KEY_Up:
        case Clutter.KEY_Down: {
            const step = symbol === Clutter.KEY_Up ? -1 : 1;
            if (!alt)
                this._list.moveLines(step);
            else if (searching)
                this._reorder(step);
            return true;
        }
        case Clutter.KEY_Page_Up:
            this._list.moveLines(-LINES_PER_PAGE);
            return true;
        case Clutter.KEY_Page_Down:
            this._list.moveLines(LINES_PER_PAGE);
            return true;
        case Clutter.KEY_Left:
            return !shift && this._moveInGrid(-1);
        case Clutter.KEY_Right:
            return !shift && this._moveInGrid(1);
        case Clutter.KEY_Delete: {
            const clip = this._list.item?.clip;
            if (!searching || this._text.text || !clip)
                return false;
            this._store.remove(clip.id);
            return true;
        }
        default:
            return false;
        }
    }

    // With a query, Left and Right edit it. The grid takes over when Right is
    // pressed at the end of the query, until Left reaches the first column.
    _moveInGrid(step) {
        if (this._list.item?.type !== 'emoji')
            return false;

        const query = this._text.text;
        if (query) {
            const atEnd = [-1, query.length].includes(this._text.cursor_position);
            if (!atEnd || this._text.get_selection() || (step < 0 && this._list.isAtLineStart))
                return false;
        }
        this._list.moveInGrid(step);
        return true;
    }

    _handleControlKey(symbol) {
        if (symbol === Clutter.KEY_Page_Up || symbol === Clutter.KEY_Page_Down) {
            if (!this._tabBar.groups.visible)
                return false;
            const step = symbol === Clutter.KEY_Page_Up ? -1 : 1;
            this._setEmojiGroup(this._tabBar.groupBeside(this._emojiGroup, step));
            return true;
        }

        const {item} = this._list;
        const clip = item?.clip;
        // Compare characters, as Caps Lock changes the key symbols.
        const key = String.fromCodePoint(Clutter.keysym_to_unicode(symbol)).toLowerCase();
        const handlers = {
            ',': () => this._showSettings(),
        };
        if (this._tabBar.scopes.includes('quill'))
            handlers['n'] = () => this._openForm();
        if (clip || item?.emoji) {
            handlers['c'] = () => this._paste(item, {copyOnly: true});
            handlers['k'] = () => this._openActions();
        }
        if (clip) {
            handlers['p'] = () => this._togglePin(clip);
            handlers['t'] = () => this._enterMode('tag', item, clip.tag);
            handlers[' '] = () => this._addToStack(clip);
        }
        if (clip && this._canEdit(clip))
            handlers['e'] = () => this._openForm(item);

        handlers[key]?.();
        return key in handlers;
    }
}
