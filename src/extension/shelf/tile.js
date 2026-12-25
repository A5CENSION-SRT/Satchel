// SPDX-License-Identifier: GPL-3.0-or-later

import Gdk from 'gi://Gdk?version=4.0';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Gsk from 'gi://Gsk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import {isLink} from './items.js';

Gio._promisify(Gio.File.prototype, 'query_info_async');
Gio._promisify(Gio.File.prototype, 'read_async');
Gio._promisify(GdkPixbuf.Pixbuf, 'new_from_stream_at_scale_async', 'new_from_stream_finish');

const TILE_WIDTH = 101;
const ICON_SIZE = 48;
const PREVIEW_SIZE = 64;
const PREVIEW_RADIUS = 6;
const ATTRIBUTES = 'standard::display-name,standard::icon,standard::content-type,thumbnail::path';

export const Tile = GObject.registerClass(
class SatchelShelfTile extends Gtk.FlowBoxChild {
    constructor({uri, _, onPress, onClick, onOpen, onRemove}) {
        super({css_classes: ['tile'], width_request: TILE_WIDTH});
        this.uri = uri;
        this.isMissing = false;
        // The text of a note, or null.
        this.note = null;
        this._noteName = _('Note');

        const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 4});
        box.append(this._createPreview());
        this._appendLabels(box, _);
        this._removeButton = this._createRemoveButton(_('Remove from Shelf'), onRemove);

        this.child = new Gtk.Overlay({child: box});
        this.child.add_overlay(this._removeButton);
        this.child.add_overlay(new Gtk.Image({
            icon_name: 'object-select-symbolic',
            halign: Gtk.Align.START,
            valign: Gtk.Align.START,
            can_target: false,
            css_classes: ['check'],
        }));

        this.clickGesture = new Gtk.GestureClick();
        this.clickGesture.connect('pressed', onPress);
        this.clickGesture.connect('released', (_gesture, presses) => {
            if (presses === 2)
                onOpen();
            else
                onClick();
        });
        this.add_controller(this.clickGesture);
    }

    _createPreview() {
        // A Gtk.Picture would grow with the width of the tile.
        this._icon = new Gtk.Image({pixel_size: ICON_SIZE});
        this._preview = new Gtk.Stack({height_request: PREVIEW_SIZE});
        this._preview.add_child(this._icon);
        this._paper = new Gtk.Label({
            wrap: true,
            wrap_mode: Pango.WrapMode.WORD_CHAR,
            ellipsize: Pango.EllipsizeMode.END,
            lines: 4,
            xalign: 0,
            yalign: 0,
            max_width_chars: 1,
            css_classes: ['paper'],
        });
        this._preview.add_child(this._paper);
        return this._preview;
    }

    _appendLabels(box, _) {
        this._name = new Gtk.Label({
            ellipsize: Pango.EllipsizeMode.MIDDLE,
            wrap: true,
            wrap_mode: Pango.WrapMode.WORD_CHAR,
            lines: 2,
            justify: Gtk.Justification.CENTER,
            max_width_chars: 1,
            hexpand: true,
            css_classes: ['caption'],
        });
        this._missingLabel = new Gtk.Label({
            label: _('Missing'),
            visible: false,
            css_classes: ['caption', 'error'],
        });
        box.append(this._name);
        box.append(this._missingLabel);
    }

    _createRemoveButton(tooltip, onRemove) {
        const button = new Gtk.Button({
            icon_name: 'window-close-symbolic',
            tooltip_text: tooltip,
            halign: Gtk.Align.END,
            valign: Gtk.Align.START,
            // Delete does the same.
            focusable: false,
            css_classes: ['remove', 'circular', 'osd'],
        });
        button.connect('clicked', onRemove);
        return button;
    }

    isOnRemoveButton(x, y) {
        const widget = this.pick(x, y, Gtk.PickFlags.DEFAULT);
        return widget === this._removeButton || Boolean(widget?.is_ancestor(this._removeButton));
    }

    async refresh() {
        if (this.note !== null) {
            this._name.label = this._noteName;
            this._paper.label = this.note.trim().slice(0, 200);
            this._preview.visible_child = this._paper;
            this.tooltip_text = this.note.trim().slice(0, 1000);
            return;
        }

        const file = Gio.File.new_for_uri(this.uri);
        if (isLink(this.uri)) {
            this._name.label = this.uri.replace(/^https?:\/\/(www\.)?/i, '');
            this._icon.gicon = Gio.content_type_get_icon('text/html');
            this.tooltip_text = this.uri;
            return;
        }

        this.tooltip_text = file.get_parse_name();
        let info = null;
        try {
            info = await file.query_info_async(ATTRIBUTES,
                Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null);
        } catch {
            // Deleted, moved, or on a drive that is not mounted.
        }

        this.isMissing = info === null;
        this._missingLabel.visible = this.isMissing;
        this._name.label = info?.get_display_name() ?? file.get_basename();
        if (this.isMissing) {
            this.add_css_class('missing');
            const [type] = Gio.content_type_guess(file.get_basename(), null);
            this._icon.set({gicon: Gio.content_type_get_icon(type), pixel_size: ICON_SIZE});
            return;
        }
        this.remove_css_class('missing');
        const showIcon = () => this._icon.set({gicon: info.get_icon(), pixel_size: ICON_SIZE});
        // A picture from before stays until the new one is loaded.
        if (this._icon.get_storage_type() !== Gtk.ImageType.PAINTABLE)
            showIcon();
        if (!await this._loadPreview(file, info))
            showIcon();
    }

    // Returns whether there is one.
    async _loadPreview(file, info) {
        const thumbnail = info.get_attribute_byte_string('thumbnail::path');
        if (thumbnail)
            file = Gio.File.new_for_path(thumbnail);
        else if (!info.get_content_type()?.startsWith('image/'))
            return false;

        try {
            const size = PREVIEW_SIZE * this.scale_factor;
            const stream = await file.read_async(GLib.PRIORITY_LOW, null);
            const pixbuf = await GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(
                stream, size, size, true, null);
            this._icon.set({paintable: this._createPaintable(pixbuf), pixel_size: PREVIEW_SIZE});
            return true;
        } catch {
            return false;
        }
    }

    // A texture alone would ask for one unit per pixel, too much on a scaled screen.
    _createPaintable(pixbuf) {
        const [width, height] = [pixbuf.width, pixbuf.height].map(size => size / this.scale_factor);
        const area = new Graphene.Rect().init(0, 0, width, height);
        const snapshot = new Gtk.Snapshot();
        snapshot.push_rounded_clip(new Gsk.RoundedRect().init_from_rect(area, PREVIEW_RADIUS));
        snapshot.append_texture(Gdk.Texture.new_for_pixbuf(pixbuf), area);
        snapshot.pop();
        return snapshot.to_paintable(new Graphene.Size().init(width, height));
    }
});
