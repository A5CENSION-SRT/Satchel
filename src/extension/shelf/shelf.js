#!/usr/bin/env -S gjs -m
// SPDX-License-Identifier: GPL-3.0-or-later
//
// The shelf window. It runs as its own process because dropped files are only
// available to a Wayland client, not to Shell code. ShelfController starts it
// and talks to it with one JSON object per line:
//   stdin:  {cmd: 'show', color, dark}, with the look of the top bar
//           {cmd: 'hide'}
//           {cmd: 'contents', active}, whether to show more than the tray itself
//           {cmd: 'near', active}, a drag that could be dropped here is close
//   stdout: {event: 'count', count}, also sent once when the helper is ready
//           {event: 'hover' | 'drag' | 'receive', active}
//           {event: 'clipboard', active}, whether it holds items from here
//           {event: 'paste', uris}, into the app that was used before
//           {event: 'close'}

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

import {ShelfItems} from './items.js';
import {Tile} from './tile.js';
import {TrayShape} from './trayShape.js';
import {acceptedFormats, addFrom, createProvider} from './transfer.js';

Gio._promisify(Gio.DataInputStream.prototype, 'read_line_async', 'read_line_finish_utf8');

const COLUMNS = 6;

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

function existingUris(tiles) {
    return tiles.filter(tile => !tile.missing).map(tile => tile.uri);
}

// These come before the widget's own keys. FlowBox, for one, keeps Escape.
function addShortcuts(widget, shortcuts) {
    const controller = new Gtk.ShortcutController({propagation_phase: Gtk.PropagationPhase.CAPTURE});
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
        this._buildWindow();
        this._items.load();
        this._items.onChanged = () => this._sync();
        this._sync();
    }

    show(color, dark) {
        this._shape.setColor(color);
        Adw.StyleManager.get_default().color_scheme = dark
            ? Adw.ColorScheme.FORCE_DARK : Adw.ColorScheme.FORCE_LIGHT;
        this._grid.unselect_all();
        this._tiles.forEach(tile => tile.refresh());
        this._window.present();
    }

    hide() {
        this._window.visible = false;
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

        // The hint covers the items while something is dragged over them, and
        // is all there is to see on an empty shelf.
        const hint = this._createHint();
        this._content = new Gtk.Overlay({child: box, css_classes: ['content']});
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

        // The Shell gives the window the keyboard only when the user opened it.
        this._window.connect('notify::is-active', () => {
            if (this._window.is_active)
                this._focusTile(0);
        });
        addShortcuts(this._window, {
            'Escape': () => send('close'),
            '<Control>v': () => this._add(this._clipboard),
        });
    }

    // All of it is about the selected items, or everything when none is selected.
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
        this._clearButton.connect('clicked', () => this._remove(this._selectedOrAll()));
        const closeButton = new Gtk.Button({
            icon_name: 'window-close-symbolic',
            tooltip_text: _('Close'),
            css_classes: ['flat', 'circular'],
        });
        closeButton.connect('clicked', () => send('close'));

        const buttons = new Gtk.Box({spacing: 4});
        buttons.append(this._pasteButton);
        buttons.append(this._clearButton);
        buttons.append(closeButton);
        return new Gtk.CenterBox({start_widget: handle, end_widget: buttons});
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

        // By default these keys also change the selection, which would undo one
        // made with Space. Shift with the arrows still extends it.
        const chosen = () => this._chosen(this._grid.get_focus_child());
        const move = (step, count) => () => this._grid.emit('move-cursor', step, count, false, true);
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
            label: _('Drop files, images or links here'),
            css_classes: ['heading'],
        }));

        const hint = new Gtk.Box({css_classes: ['hint'], can_target: false});
        hint.append(box);
        return hint;
    }

    _sync() {
        const {uris} = this._items;
        for (const [uri, tile] of this._tiles) {
            if (!uris.includes(uri)) {
                this._grid.remove(tile);
                this._tiles.delete(uri);
            }
        }
        for (const uri of uris) {
            if (this._tiles.has(uri))
                continue;
            const tile = new Tile({
                uri,
                _,
                onClick: () => this._toggleSelected(tile),
                onOpen: () => this._open([tile]),
                onRemove: () => this._remove([tile]),
            });
            const source = this._addDragSource(tile,
                () => tile.is_selected() ? this._chosen(tile) : [tile]);
            // The grid would take a quick drag for drawing a box around tiles, so
            // the tile claims the press, for a click as well as for a drag.
            source.group(tile.click);
            source.connect('begin', () => {
                const [, x, y] = source.get_point(null);
                source.set_state(tile.isOnRemoveButton(x, y)
                    ? Gtk.EventSequenceState.DENIED : Gtk.EventSequenceState.CLAIMED);
            });
            if (this._window.visible)
                tile.add_css_class('new');
            this._tiles.set(uri, tile);
            this._grid.append(tile);
            tile.refresh();
        }

        const count = uris.length;
        const columns = Math.min(Math.max(count, 1), COLUMNS);
        this._grid.max_children_per_line = columns;
        this._grid.min_children_per_line = columns;
        this._syncHeader();
        this._itemsBox.visible = count > 0;
        setCssClass(this._content, 'filled', count > 0);
        send('count', {count});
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
        if (tile && !tile.is_focus()) {
            tile.child_focus(Gtk.DirectionType.TAB_FORWARD);
            this._grid.unselect_child(tile);
        }
    }

    // FlowBox's own signal for this also opens the tile.
    _toggleSelected(tile = this._grid.get_focus_child()) {
        if (tile.is_selected())
            this._grid.unselect_child(tile);
        else
            this._grid.select_child(tile);
    }

    // The selected tiles, or the given one when none is selected.
    _chosen(tile) {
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
            Gio.AppInfo.launch_default_for_uri_async(uri, context, null, (_source, result) => {
                try {
                    Gio.AppInfo.launch_default_for_uri_finish(result);
                } catch (e) {
                    this._notify(e.message);
                }
            });
        }
    }

    // The focus moves on to the next item that stays.
    _remove(tiles) {
        const index = this._grid.get_focus_child()?.get_index();
        const before = tiles.filter(tile => tile.get_index() < index).length;
        this._items.remove(tiles.map(tile => tile.uri));
        if (index !== undefined)
            this._focusTile(index - before);
    }

    _copy(tiles) {
        const uris = existingUris(tiles);
        if (uris.length === 0)
            return;
        this._clipboard.set_content(createProvider(uris));
        this._notify(_('Copied'));
    }

    // Left to the Shell, as a window without the focus can't use the clipboard.
    _paste(tiles) {
        const uris = existingUris(tiles);
        if (uris.length > 0)
            send('paste', {uris});
    }

    // Takes what a drop or the clipboard holds.
    async _add(source) {
        let added = false;
        try {
            added = await addFrom(source, this._items);
        } catch (e) {
            printerr(`Satchel: the shelf could not read the item: ${e.message}`);
        }
        if (!added)
            this._notify(_('Only files, images and links can be kept'));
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
            const uris = existingUris(getTiles());
            if (uris.length === 0)
                return null;
            count = uris.length;
            source.set_icon(new Gtk.WidgetPaintable({widget}).get_current_image(), x, y);
            return createProvider(uris);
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
        // get_drag() is set when the drag started on the shelf itself.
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
        // The Shell has gone or dropped the pipe.
        if (line === null)
            break;
        const {cmd, active, color, dark} = JSON.parse(line);
        switch (cmd) {
        case 'show':
            shelf.show(color, dark);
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
// Set for this process only, not for the apps that are opened from it.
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
