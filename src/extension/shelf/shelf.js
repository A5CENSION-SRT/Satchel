// SPDX-License-Identifier: GPL-3.0-or-later
//
// The shelf window. It runs as its own process because dropped files are only
// available to a Wayland client, not to Shell code. ShelfController starts it
// and talks to it with one JSON object per line:
//   stdin:  {cmd: 'show' | 'hide'}
//   stdout: {event: 'count', count}
//           {event: 'hover' | 'drag' | 'receive', active}
//           {event: 'close'}

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

import {ShelfItems, isLink} from './items.js';
import {Tile} from './tile.js';

Gio._promisify(Gdk.Drop.prototype, 'read_async');
Gio._promisify(Gdk.Drop.prototype, 'read_value_async');
Gio._promisify(Gio.DataInputStream.prototype, 'read_line_async', 'read_line_finish_utf8');

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const COLUMNS = 4;

const shelfDir = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
const extensionDir = GLib.path_get_dirname(shelfDir);
const domain = GLib.path_get_basename(extensionDir);
imports.gettext.bindtextdomain(domain, GLib.build_filenamev([extensionDir, 'locale']));
const _ = text => GLib.dgettext(domain, text);

function send(event, details = {}) {
    print(JSON.stringify({event, ...details}));
}

function createProvider(uris) {
    if (!uris.some(isLink)) {
        const files = uris.map(uri => Gio.File.new_for_uri(uri));
        return Gdk.ContentProvider.new_for_value(Gdk.FileList.new_from_array(files));
    }
    // A file list is sent through the file transfer portal, which drops links.
    const encode = text => new GLib.Bytes(new TextEncoder().encode(text));
    return Gdk.ContentProvider.new_union([
        Gdk.ContentProvider.new_for_bytes('text/uri-list', encode(uris.map(uri => `${uri}\r\n`).join(''))),
        Gdk.ContentProvider.new_for_bytes('text/plain;charset=utf-8', encode(uris.join('\n'))),
    ]);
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

    show() {
        this._tiles.forEach(tile => tile.refresh());
        this._window.present();
    }

    hide() {
        this._window.visible = false;
    }

    _buildWindow() {
        this._countLabel = new Gtk.Label();
        const handleContent = new Gtk.Box({
            spacing: 4,
            css_classes: ['handle'],
            tooltip_text: _('Drag to move everything out at once'),
        });
        handleContent.append(new Gtk.Image({icon_name: 'list-drag-handle-symbolic'}));
        handleContent.append(this._countLabel);
        this._addDragSource(handleContent, () => [...this._tiles.values()]);

        const clearButton = new Gtk.Button({label: _('Clear'), css_classes: ['flat']});
        clearButton.connect('clicked', () => this._items.clear());
        const closeButton = new Gtk.Button({
            icon_name: 'window-close-symbolic',
            tooltip_text: _('Close'),
            css_classes: ['flat', 'circular'],
        });
        closeButton.connect('clicked', () => send('close'));

        const endBox = new Gtk.Box({spacing: 4});
        endBox.append(clearButton);
        endBox.append(closeButton);
        this._header = new Gtk.CenterBox({start_widget: handleContent, end_widget: endBox});

        this._grid = new Gtk.FlowBox({
            selection_mode: Gtk.SelectionMode.NONE,
            homogeneous: true,
            min_children_per_line: COLUMNS,
            max_children_per_line: COLUMNS,
            column_spacing: 4,
            row_spacing: 4,
            valign: Gtk.Align.START,
        });
        this._scroller = new Gtk.ScrolledWindow({
            child: this._grid,
            hscrollbar_policy: Gtk.PolicyType.NEVER,
            propagate_natural_height: true,
            max_content_height: 270,
        });

        this._empty = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 6,
            css_classes: ['empty'],
        });
        this._empty.append(new Gtk.Image({icon_name: 'folder-drag-accept-symbolic', pixel_size: 32}));
        this._empty.append(new Gtk.Label({
            label: _('Drop files, images or links here'),
            css_classes: ['heading'],
        }));

        const content = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 8,
            css_classes: ['content'],
        });
        content.append(this._header);
        content.append(this._scroller);
        content.append(this._empty);
        this._addDropTarget(content);

        const motion = new Gtk.EventControllerMotion();
        motion.connect('enter', () => send('hover', {active: true}));
        motion.connect('leave', () => send('hover', {active: false}));
        content.add_controller(motion);

        this._toasts = new Adw.ToastOverlay({child: content});
        this._window = new Adw.Window({
            title: _('Satchel Shelf'),
            content: this._toasts,
            resizable: false,
            hide_on_close: true,
            width_request: 440,
            height_request: 1,
        });
        // Setting css_classes would drop the classes that draw the background.
        this._window.add_css_class('shelf');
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
            const tile = new Tile({uri, _, onRemove: () => this._items.remove(uri)});
            this._addDragSource(tile, () => [tile]);
            this._tiles.set(uri, tile);
            this._grid.append(tile);
            tile.refresh();
        }

        const count = uris.length;
        this._countLabel.label = GLib.dngettext(domain, '%d item', '%d items', count)
            .replace('%d', count);
        this._header.visible = count > 0;
        this._scroller.visible = count > 0;
        this._empty.visible = count === 0;
        send('count', {count});
    }

    // Only copying is offered, so that a drag never moves the original files.
    _addDragSource(widget, getTiles) {
        const source = new Gtk.DragSource({actions: Gdk.DragAction.COPY});
        source.connect('prepare', (_source, x, y) => {
            const uris = getTiles().filter(tile => !tile.missing).map(tile => tile.uri);
            if (uris.length === 0)
                return null;
            source.set_icon(new Gtk.WidgetPaintable({widget}).get_current_image(), x, y);
            return createProvider(uris);
        });
        source.connect('drag-begin', () => send('drag', {active: true}));
        source.connect('drag-end', () => send('drag', {active: false}));
        widget.add_controller(source);
    }

    _addDropTarget(widget) {
        const builder = new Gdk.ContentFormatsBuilder();
        builder.add_gtype(Gdk.FileList.$gtype);
        builder.add_gtype(String.$gtype);
        IMAGE_TYPES.forEach(type => builder.add_mime_type(type));
        const target = new Gtk.DropTargetAsync({
            actions: Gdk.DragAction.COPY,
            formats: builder.to_formats().union_deserialize_mime_types(),
        });
        // get_drag() is set when the drag started on the shelf itself.
        target.connect('accept', (_target, drop) =>
            !drop.get_drag() && drop.formats.match(target.formats));
        target.connect('drag-enter', () => {
            widget.add_css_class('drop-target');
            return Gdk.DragAction.COPY;
        });
        target.connect('drag-leave', () => widget.remove_css_class('drop-target'));
        target.connect('drop', (_target, drop) => {
            widget.remove_css_class('drop-target');
            this._receive(drop);
            return true;
        });
        widget.add_controller(target);
    }

    async _receive(drop) {
        send('receive', {active: true});
        let accepted = false;
        try {
            accepted = await this._readDrop(drop);
        } catch (e) {
            printerr(`Satchel: the drop could not be read: ${e.message}`);
        }
        drop.finish(accepted ? Gdk.DragAction.COPY : 0);
        if (!accepted)
            this._toasts.add_toast(new Adw.Toast({title: _('Only files, images and links can be kept'), timeout: 2}));
        send('receive', {active: false});
    }

    // Prefers files, then image data, then links: a picture dragged from a web
    // page usually offers its address as well.
    async _readDrop(drop) {
        let uris = [];
        if (drop.formats.union_deserialize_gtypes().contain_gtype(Gdk.FileList.$gtype)) {
            const list = await drop.read_value_async(Gdk.FileList.$gtype, GLib.PRIORITY_DEFAULT, null);
            uris = list.get_files().map(file => file.get_uri());
        }
        const hasImage = IMAGE_TYPES.some(type => drop.formats.contain_mime_type(type));
        if (hasImage && uris.every(isLink)) {
            const [stream, mime] = await drop.read_async(IMAGE_TYPES, GLib.PRIORITY_DEFAULT, null);
            await this._items.addImage(stream, mime);
            return true;
        }
        if (uris.length === 0) {
            const text = await drop.read_value_async(String.$gtype, GLib.PRIORITY_DEFAULT, null);
            uris = text.trim().split(/\s+/);
            if (!uris.every(isLink))
                return false;
        }
        this._items.add(uris);
        return true;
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
        const {cmd} = JSON.parse(line);
        if (cmd === 'show')
            shelf.show();
        else if (cmd === 'hide')
            shelf.hide();
    }
    loop.quit();
}

GLib.set_prgname('satchel-shelf');
Adw.init();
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
