#!/usr/bin/env -S gjs -m
// SPDX-License-Identifier: GPL-3.0-or-later
//
// The shelf window. It runs as its own process because dropped files are only
// available to a Wayland client, not to Shell code. ShelfController starts it
// and talks to it with one JSON object per line:
//   stdin:  {cmd: 'show' | 'look', color, dark}, with the look of the top bar
//           {cmd: 'hide'}
//           {cmd: 'notes', notes: [{id, text}]}, all quick notes of Satchel
//           {cmd: 'add', uris, images: [{path, mime}]}
//           {cmd: 'modifiers', shift, ctrl}, the answer to 'press'
//           {cmd: 'contents', active}, whether to show more than the tray itself
//           {cmd: 'near', active}, a drag that could be dropped here is close
//   stdout: {event: 'count', count}, also sent once when the helper is ready
//           {event: 'hover' | 'drag' | 'receive', active}
//           {event: 'clipboard', active}, whether it holds items from here
//           {event: 'paste', uris}, into the app that was used before
//           {event: 'note', text}, a text to keep as a quick note
//           {event: 'open-note', id}
//           {event: 'press'}, the mouse button on an item
//           {event: 'keyboard', active}, whether the shelf needs the keyboard now
//           {event: 'close'}

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

import {getNoteId} from '../lib/noteUri.js';
import {ShelfItems} from './items.js';
import {NoteEditor} from './noteEditor.js';
import {Tile} from './tile.js';
import {TrayShape} from './trayShape.js';
import {acceptedFormats, addFrom, createProvider, MAX_NOTE_LENGTH} from './transfer.js';

Gio._promisify(Gio.DataInputStream.prototype, 'read_line_async', 'read_line_finish_utf8');
Gio._promisify(Gio.File.prototype, 'read_async');

const COLUMNS = 6;
// Password managers mark what must not be kept with this.
const SECRET_MIME = 'x-kde-passwordManagerHint';

const shelfDir = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
const extensionDir = GLib.path_get_dirname(shelfDir);
const domain = GLib.path_get_basename(extensionDir);
imports.gettext.bindtextdomain(domain, GLib.build_filenamev([extensionDir, 'locale']));
const _ = text => GLib.dgettext(domain, text);

function send(event, details = {}) {
    print(JSON.stringify({event, ...details}));
}

function setCssClass(widget, name, active) {
    if (active)
        widget.add_css_class(name);
    else
        widget.remove_css_class(name);
}

function countItems(count) {
    return GLib.dngettext(domain, '%d item', '%d items', count).replace('%d', count);
}

function withoutMissing(tiles) {
    return tiles.filter(tile => !tile.isMissing);
}

// They run before the widget's own keys; FlowBox, for one, keeps Escape.
function addShortcuts(widget, shortcuts) {
    const controller = new Gtk.ShortcutController({
        propagation_phase: Gtk.PropagationPhase.CAPTURE,
    });
    for (const [trigger, callback] of Object.entries(shortcuts)) {
        controller.add_shortcut(new Gtk.Shortcut({
            trigger: Gtk.ShortcutTrigger.parse_string(trigger),
            action: Gtk.CallbackAction.new(() => {
                callback();
                return true;
            }),
        }));
    }
    widget.add_controller(controller);
}

class Shelf {
    constructor() {
        this._items = new ShelfItems(GLib.build_filenamev([GLib.get_user_data_dir(), 'satchel']));
        this._tiles = new Map();
        // Null until the Shell has answered the last press.
        this._modifiers = null;
        this._clickedTile = null;
        // Where a selection with Shift starts.
        this._anchor = null;
        // Set while the clipboard waits for the keyboard.
        this._wantsClipboard = false;
        this._buildWindow();
        this._items.load();
        this._items.onChanged = () => this._sync();
        this._sync();
    }

    show(color, dark) {
        this.setLook(color, dark);
        this._endQuestion();
        this._closeEditor();
        this._wantsClipboard = false;
        this._grid.unselect_all();
        this._anchor = null;
        this._tiles.forEach(tile => tile.refresh());
        this._window.present();
    }

    setLook(color, dark) {
        this._shape.setColor(color);
        Adw.StyleManager.get_default().color_scheme = dark
            ? Adw.ColorScheme.FORCE_DARK : Adw.ColorScheme.FORCE_LIGHT;
    }

    hide() {
        this._window.visible = false;
    }

    setNotes(notes) {
        this._items.setNotes(notes);
    }

    setModifiers(shift, ctrl) {
        this._modifiers = {shift, ctrl};
        const tile = this._clickedTile;
        this._clickedTile = null;
        if (tile?.get_parent())
            this._click(tile);
    }

    async put(uris, images) {
        if (uris.length > 0)
            this._items.add(uris);
        for (const {path, mime} of images) {
            try {
                const stream = await Gio.File.new_for_path(path).read_async(
                    GLib.PRIORITY_DEFAULT, null);
                await this._items.addImage(stream, mime);
            } catch (e) {
                printerr(`Satchel: an image could not be put on the shelf: ${e.message}`);
            }
        }
    }

    showContents(active) {
        setCssClass(this._window, 'shown', active);
    }

    setNear(active) {
        setCssClass(this._content, 'near', active);
    }

    _buildWindow() {
        const box = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 4,
            css_classes: ['items'],
        });
        box.append(this._createHeader());
        box.append(this._createGrid());
        this._itemsBox = box;
        this._confirmBox = this._createConfirm();
        this._pages = new Gtk.Stack({
            transition_type: Gtk.StackTransitionType.CROSSFADE,
            vhomogeneous: false,
        });
        this._pages.add_child(box);
        this._pages.add_child(this._confirmBox);
        this._editor = new NoteEditor({
            _,
            onSave: () => this._saveNote(),
            onCancel: () => this._discardNote(),
        });
        addShortcuts(this._editor.widget,
            {'<Control>Return|<Control>KP_Enter': () => this._saveNote()});
        this._pages.add_child(this._editor.widget);

        // Covers the items during a drag, and is all there is on an empty shelf.
        const hint = this._createHint();
        this._hint = hint;
        this._content = new Gtk.Overlay({child: this._pages, css_classes: ['content']});
        this._content.add_overlay(hint);
        this._content.set_measure_overlay(hint, true);
        this._addDropTarget(this._content);

        const motion = new Gtk.EventControllerMotion();
        motion.connect('enter', () => send('hover', {active: true}));
        motion.connect('leave', () => send('hover', {active: false}));
        this._content.add_controller(motion);

        this._toasts = new Adw.ToastOverlay({child: this._content});
        this._shape = new TrayShape(this._toasts);
        this._window = new Adw.Window({
            title: _('Satchel Shelf'),
            content: this._shape,
            resizable: false,
            hide_on_close: true,
            width_request: 780,
            height_request: 1,
        });
        this._window.add_css_class('shelf');

        this._clipboard = this._window.get_clipboard();
        this._clipboard.connect('notify::local',
            () => send('clipboard', {active: this._clipboard.local}));

        this._window.connect('notify::is-active', () => {
            if (!this._window.is_active)
                return;
            if (this._wantsClipboard)
                this._readClipboard();
            else if (!this._isAsking && !this._isWriting)
                this._focusTile(0);
        });
        addShortcuts(this._window, {
            'Escape': () => this._escape(),
            '<Control>n': () => this._writeNote(),
            '<Control>v': () => this._isWriting ? this._editor.paste() : this._addClipboard(),
        });
    }

    _createHeader() {
        this._countLabel = new Gtk.Label();
        const handle = new Gtk.Box({
            spacing: 4,
            css_classes: ['handle'],
            tooltip_text: _('Drag to move these out together'),
        });
        handle.append(new Gtk.Image({icon_name: 'list-drag-handle-symbolic'}));
        handle.append(this._countLabel);
        this._addDragSource(handle, () => this._selectedOrAll());

        this._pasteButton = new Gtk.Button({
            label: _('Paste'),
            tooltip_text: _('Paste into the app behind the shelf (Ctrl+Enter)'),
            css_classes: ['flat'],
        });
        this._pasteButton.connect('clicked', () => this._paste(this._selectedOrAll()));
        this._clearButton = new Gtk.Button({css_classes: ['flat']});
        this._clearButton.connect('clicked', () => this._clear());
        const closeButton = new Gtk.Button({
            icon_name: 'window-close-symbolic',
            tooltip_text: _('Close'),
            css_classes: ['flat', 'circular'],
        });
        closeButton.connect('clicked', () => send('close'));

        const createButton = (icon, tooltip, onClick) => {
            const button = new Gtk.Button({
                icon_name: icon,
                tooltip_text: tooltip,
                css_classes: ['flat', 'circular'],
            });
            button.connect('clicked', onClick);
            return button;
        };

        const buttons = new Gtk.Box({spacing: 4});
        buttons.append(createButton('document-new-symbolic', _('New note (Ctrl+N)'),
            () => this._writeNote()));
        buttons.append(createButton('edit-paste-symbolic', _('Add from the clipboard (Ctrl+V)'),
            () => this._addClipboard()));
        buttons.append(this._pasteButton);
        buttons.append(this._clearButton);
        buttons.append(closeButton);
        return new Gtk.CenterBox({start_widget: handle, end_widget: buttons});
    }

    _createConfirm() {
        const box = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 6,
            halign: Gtk.Align.CENTER,
            css_classes: ['confirm'],
        });
        this._question = new Gtk.Label({css_classes: ['title-4']});
        box.append(this._question);
        box.append(new Gtk.Label({
            label: _('Files stay where they are, and notes stay in Satchel.'),
            css_classes: ['dim-label'],
        }));

        const cancelButton = new Gtk.Button({label: _('Cancel'), css_classes: ['pill']});
        cancelButton.connect('clicked', () => this._endQuestion());
        this._confirmButton = new Gtk.Button({
            label: _('Clear'),
            css_classes: ['pill', 'destructive-action'],
        });
        this._confirmButton.connect('clicked', () => {
            this._endQuestion();
            this._items.remove(this._items.uris);
        });
        const buttons = new Gtk.Box({
            spacing: 12,
            margin_top: 10,
            halign: Gtk.Align.CENTER,
            homogeneous: true,
        });
        buttons.append(cancelButton);
        buttons.append(this._confirmButton);
        box.append(buttons);
        return box;
    }

    get _isAsking() {
        return this._pages.visible_child === this._confirmBox;
    }

    // Selected items go at once, everything only after a question.
    _clear() {
        const selected = this._grid.get_selected_children();
        if (selected.length > 0)
            this._remove(selected);
        else
            this._clearAll();
    }

    _clearAll() {
        this._question.label = GLib.dngettext(domain,
            'Take %d item off the shelf?', 'Take all %d items off the shelf?', this._tiles.size)
            .replace('%d', this._tiles.size);
        this._pages.visible_child = this._confirmBox;
        this._confirmButton.grab_focus();
        send('keyboard', {active: true});
    }

    _endQuestion() {
        if (!this._isAsking)
            return;
        this._pages.visible_child = this._itemsBox;
        send('keyboard', {active: false});
    }

    get _isWriting() {
        return this._pages.visible_child === this._editor.widget;
    }

    _writeNote() {
        this._endQuestion();
        this._pages.visible_child = this._editor.widget;
        this._syncPages();
        this._editor.focus();
        send('keyboard', {active: true});
    }

    _saveNote() {
        if (this._editor.isBlank)
            return;
        if (this._editor.text.length > MAX_NOTE_LENGTH) {
            this._notify(_('This note is too long'));
            return;
        }
        send('note', {text: this._editor.text});
        this._discardNote();
    }

    _discardNote() {
        this._editor.clear();
        this._closeEditor();
    }

    // What was typed is still there the next time.
    _closeEditor() {
        if (!this._isWriting)
            return;
        this._pages.visible_child = this._itemsBox;
        this._syncPages();
        send('keyboard', {active: false});
    }

    _escape() {
        if (this._isAsking)
            this._endQuestion();
        else if (this._isWriting)
            this._discardNote();
        else
            send('close');
    }

    // Only the window with the keyboard can read the clipboard.
    _addClipboard() {
        // The keyboard is given back afterwards, which a question could not do without.
        this._endQuestion();
        this._wantsClipboard = true;
        if (this._window.is_active)
            this._readClipboard();
        else
            send('keyboard', {active: true});
    }

    async _readClipboard() {
        this._wantsClipboard = false;
        if (this._clipboard.formats.contain_mime_type(SECRET_MIME))
            this._notify(_('Passwords are not kept here'));
        else
            await this._add(this._clipboard);
        send('keyboard', {active: false});
    }

    _createGrid() {
        this._grid = new Gtk.FlowBox({
            selection_mode: Gtk.SelectionMode.MULTIPLE,
            activate_on_single_click: false,
            homogeneous: true,
            column_spacing: 4,
            row_spacing: 4,
            halign: Gtk.Align.CENTER,
            valign: Gtk.Align.START,
        });
        this._grid.connect('selected-children-changed', () => this._syncHeader());

        // By default, these keys also change the selection.
        const chosen = () => this._selectedOr(this._grid.get_focus_child());
        const move = (step, count) => () =>
            this._grid.emit('move-cursor', step, count, false, true);
        addShortcuts(this._grid, {
            'Left': move(Gtk.MovementStep.VISUAL_POSITIONS, -1),
            'Right': move(Gtk.MovementStep.VISUAL_POSITIONS, 1),
            'Up': move(Gtk.MovementStep.DISPLAY_LINES, -1),
            'Down': move(Gtk.MovementStep.DISPLAY_LINES, 1),
            'Tab': () => this._pasteButton.grab_focus(),
            'space': () => this._toggleSelected(),
            'Return|KP_Enter': () => this._open(chosen()),
            '<Control>Return|<Control>KP_Enter': () => this._paste(chosen()),
            'Delete': () => this._remove(chosen()),
            '<Control><Shift>Delete': () => this._clearAll(),
            '<Control>c': () => this._copy(chosen()),
        });

        return new Gtk.ScrolledWindow({
            child: this._grid,
            hscrollbar_policy: Gtk.PolicyType.NEVER,
            propagate_natural_height: true,
            max_content_height: 236,
        });
    }

    _createHint() {
        const createImage = name => new Gtk.Image({
            gicon: Gio.FileIcon.new(Gio.File.new_for_path(
                GLib.build_filenamev([shelfDir, `${name}-symbolic.svg`]))),
            pixel_size: 48,
            css_classes: [name],
        });
        const icon = new Gtk.Overlay({
            child: createImage('tray'),
            halign: Gtk.Align.CENTER,
            css_classes: ['icon'],
        });
        icon.add_overlay(createImage('arrow'));

        const box = new Gtk.Box({
            spacing: 14,
            halign: Gtk.Align.CENTER,
            hexpand: true,
        });
        box.append(icon);
        box.append(new Gtk.Label({
            label: _('Drop files, images, links or text here'),
            css_classes: ['heading'],
        }));

        const addButton = (label, onClick) => {
            const button = new Gtk.Button({
                label,
                valign: Gtk.Align.CENTER,
                css_classes: ['pill'],
            });
            button.connect('clicked', onClick);
            box.append(button);
        };
        addButton(_('New note'), () => this._writeNote());
        addButton(_('Paste from clipboard'), () => this._addClipboard());

        const hint = new Gtk.Box({css_classes: ['hint']});
        hint.append(box);
        return hint;
    }

    _sync() {
        const uris = this._items.shown;
        for (const [uri, tile] of this._tiles) {
            if (!uris.includes(uri)) {
                this._grid.remove(tile);
                this._tiles.delete(uri);
            }
        }
        for (const uri of uris) {
            if (this._tiles.has(uri)) {
                this._updateNote(this._tiles.get(uri));
                continue;
            }
            const tile = new Tile({
                uri,
                _,
                onPress: () => {
                    this._modifiers = null;
                    send('press');
                },
                onClick: () => this._click(tile),
                onOpen: () => this._open([tile]),
                onRemove: () => this._remove([tile]),
            });
            const source = this._addDragSource(tile,
                () => tile.is_selected() ? this._selectedOr(tile) : [tile]);
            // Claims the press, or the grid would take a quick drag for a selection box.
            source.group(tile.clickGesture);
            source.connect('begin', () => {
                const [, x, y] = source.get_point(null);
                source.set_state(tile.isOnRemoveButton(x, y)
                    ? Gtk.EventSequenceState.DENIED : Gtk.EventSequenceState.CLAIMED);
            });
            if (this._window.visible)
                tile.add_css_class('new');
            tile.note = this._items.getNote(uri);
            this._tiles.set(uri, tile);
            this._grid.append(tile);
            tile.refresh();
        }

        const count = uris.length;
        const columns = Math.min(Math.max(count, 1), COLUMNS);
        this._grid.max_children_per_line = columns;
        this._grid.min_children_per_line = columns;
        this._syncHeader();
        if (count === 0)
            this._endQuestion();
        this._syncPages();
        send('count', {count});
    }

    // The hint is all there is on an empty shelf, and shows over the items during a drag.
    _syncPages() {
        const isFilled = this._tiles.size > 0;
        this._pages.visible = isFilled || this._isWriting;
        this._hint.visible = !this._isWriting;
        // Its buttons must not take clicks meant for the items below.
        this._hint.can_target = !isFilled;
        setCssClass(this._content, 'filled', isFilled);
    }

    _updateNote(tile) {
        const note = this._items.getNote(tile.uri);
        if (note === tile.note)
            return;
        tile.note = note;
        tile.refresh();
    }

    _syncHeader() {
        const selected = this._grid.get_selected_children().length;
        this._countLabel.label = selected > 0
            ? GLib.dngettext(domain, '%d selected', '%d selected', selected).replace('%d', selected)
            : countItems(this._tiles.size);
        this._clearButton.label = selected > 0 ? _('Remove') : _('Clear');
    }

    // grab_focus() would not move the cursor that the arrow keys start from.
    _focusTile(index) {
        const tile = this._grid.get_child_at_index(Math.min(index, this._tiles.size - 1));
        if (!tile || tile.is_focus())
            return;
        // It changes the selection as well.
        const selected = this._grid.get_selected_children();
        tile.child_focus(Gtk.DirectionType.TAB_FORWARD);
        this._grid.unselect_all();
        selected.forEach(child => this._grid.select_child(child));
    }

    _click(tile) {
        // The tap of a touchpad is over before the answer comes.
        if (!this._modifiers) {
            this._clickedTile = tile;
            return;
        }
        // So that the arrow keys go on from here.
        if (this._window.is_active)
            this._focusTile(tile.get_index());
        this._select(tile);
    }

    // FlowBox's own signal for this also opens the tile.
    _toggleSelected(tile = this._grid.get_focus_child()) {
        if (tile.is_selected())
            this._grid.unselect_child(tile);
        else
            this._grid.select_child(tile);
    }

    // As in a file manager: a click selects one item, Ctrl adds or takes away one, and
    // Shift selects all from the last one.
    _select(tile) {
        const {shift, ctrl} = this._modifiers;
        const from = this._anchor?.get_index() ?? -1;
        if (shift && from >= 0) {
            this._selectRange(from, tile.get_index(), ctrl);
            return;
        }
        this._anchor = tile;
        if (ctrl) {
            this._toggleSelected(tile);
            return;
        }
        const wasOnlyOne = tile.is_selected() && this._grid.get_selected_children().length === 1;
        this._grid.unselect_all();
        if (!wasOnlyOne)
            this._grid.select_child(tile);
    }

    _selectRange(from, to, keepsOthers) {
        if (!keepsOthers)
            this._grid.unselect_all();
        for (let index = Math.min(from, to); index <= Math.max(from, to); index++)
            this._grid.select_child(this._grid.get_child_at_index(index));
    }

    _selectedOr(tile) {
        const selected = this._grid.get_selected_children();
        return selected.length > 0 ? selected : [tile];
    }

    _selectedOrAll() {
        const selected = this._grid.get_selected_children();
        return selected.length > 0 ? selected : [...this._tiles.values()];
    }

    _open(tiles) {
        const context = this._window.get_display().get_app_launch_context();
        for (const {uri} of tiles) {
            if (getNoteId(uri)) {
                send('open-note', {id: getNoteId(uri)});
                continue;
            }
            Gio.AppInfo.launch_default_for_uri_async(uri, context, null, (_source, result) => {
                try {
                    Gio.AppInfo.launch_default_for_uri_finish(result);
                } catch (e) {
                    this._notify(e.message);
                }
            });
        }
    }

    // The focus moves on to the next item.
    _remove(tiles) {
        const index = this._grid.get_focus_child()?.get_index();
        const before = tiles.filter(tile => tile.get_index() < index).length;
        this._items.remove(tiles.map(tile => tile.uri));
        if (index !== undefined)
            this._focusTile(index - before);
    }

    _copy(tiles) {
        const existing = withoutMissing(tiles);
        if (existing.length === 0)
            return;
        this._clipboard.set_content(createProvider(existing));
        this._notify(_('Copied'));
    }

    // Left to the Shell, as a window without the focus can't use the clipboard.
    _paste(tiles) {
        const uris = withoutMissing(tiles).map(({uri}) => uri);
        if (uris.length > 0)
            send('paste', {uris});
    }

    async _add(source) {
        let added = false;
        try {
            added = await addFrom(source, this._items, text => send('note', {text}));
        } catch (e) {
            printerr(`Satchel: the shelf could not read the item: ${e.message}`);
        }
        if (!added)
            this._notify(_('This can’t be kept here'));
        else if (this._window.is_active && !this._grid.get_focus_child())
            this._focusTile(this._tiles.size - 1);
        return added;
    }

    _notify(title) {
        this._toasts.dismiss_all();
        this._toasts.add_toast(new Adw.Toast({title, timeout: 2}));
    }

    // Only copying is offered, so that a drag never moves the original files.
    _addDragSource(widget, getTiles) {
        let count = 0;
        const source = new Gtk.DragSource({actions: Gdk.DragAction.COPY});
        source.connect('prepare', (_source, x, y) => {
            const tiles = withoutMissing(getTiles());
            if (tiles.length === 0)
                return null;
            count = tiles.length;
            source.set_icon(new Gtk.WidgetPaintable({widget}).get_current_image(), x, y);
            return createProvider(tiles);
        });
        source.connect('drag-begin', (_source, drag) => {
            send('drag', {active: true});
            if (count > 1) {
                Gtk.DragIcon.get_for_drag(drag).child =
                    new Gtk.Label({label: countItems(count), css_classes: ['drag-count']});
                drag.set_hotspot(-12, -12);
            }
        });
        source.connect('drag-end', () => send('drag', {active: false}));
        widget.add_controller(source);
        return source;
    }

    _addDropTarget(widget) {
        const target = new Gtk.DropTargetAsync({
            actions: Gdk.DragAction.COPY,
            formats: acceptedFormats(),
        });
        // From the shelf itself.
        target.connect('accept', (_target, drop) =>
            !drop.get_drag() && drop.formats.match(target.formats));
        target.connect('drag-enter', () => {
            widget.add_css_class('over');
            return Gdk.DragAction.COPY;
        });
        target.connect('drag-leave', () => widget.remove_css_class('over'));
        target.connect('drop', (_target, drop) => {
            widget.remove_css_class('over');
            this._receive(drop);
            return true;
        });
        widget.add_controller(target);
    }

    async _receive(drop) {
        send('receive', {active: true});
        const added = await this._add(drop);
        drop.finish(added ? Gdk.DragAction.COPY : 0);
        send('receive', {active: false});
    }
}

async function readCommands(shelf, loop) {
    const input = new Gio.DataInputStream({
        base_stream: new GioUnix.InputStream({fd: 0, close_fd: false}),
    });
    for (;;) {
        const [line] = await input.read_line_async(GLib.PRIORITY_DEFAULT, null);
        if (line === null)
            break;
        const {cmd, active, ...details} = JSON.parse(line);
        switch (cmd) {
        case 'show':
            shelf.show(details.color, details.dark);
            break;
        case 'look':
            shelf.setLook(details.color, details.dark);
            break;
        case 'notes':
            shelf.setNotes(details.notes);
            break;
        case 'add':
            await shelf.put(details.uris, details.images);
            break;
        case 'modifiers':
            shelf.setModifiers(details.shift, details.ctrl);
            break;
        case 'hide':
            shelf.hide();
            break;
        case 'contents':
            shelf.showContents(active);
            break;
        case 'near':
            shelf.setNear(active);
            break;
        }
    }
    loop.quit();
}

GLib.set_prgname('satchel-shelf');
Adw.init();
// Not for the apps that are opened from here.
GLib.unsetenv('GDK_BACKEND');
const css = new Gtk.CssProvider();
css.load_from_path(GLib.build_filenamev([shelfDir, 'style.css']));
Gtk.StyleContext.add_provider_for_display(
    Gdk.Display.get_default(), css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);

const loop = new GLib.MainLoop(null, false);
readCommands(new Shelf(), loop).catch(e => {
    printerr(`Satchel: ${e.message}`);
    loop.quit();
});
await loop.runAsync();
System.exit(0);
