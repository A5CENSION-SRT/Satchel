// SPDX-License-Identifier: GPL-3.0-or-later

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GnomeQR from 'gi://GnomeQR';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

Gio._promisify(GnomeQR, 'generate_qr_code_async');

// The most bytes that fit into the largest QR code.
const MAX_BYTES = 2953;
// The empty border that readers need, and the smallest module they can make out
// on a screen.
const QUIET_ZONE = 4;
const MIN_MODULE = 3;
// Room for the round corners of the paper, which must not cut into that border.
const CORNERS = 12;

// Shows a text as a QR code, dark on white in every style.
export class QrView {
    constructor({onKeyPress, onResize}) {
        this._onResize = onResize;
        this._cancellable = null;
        // Width and height in CSS pixels.
        this.side = 0;

        this.actor = new St.BoxLayout({
            style_class: 'satchel-qr',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            can_focus: true,
            visible: false,
        });
        this.actor.connect('key-press-event', (_actor, event) => onKeyPress(event));

        this._code = new Clutter.Actor({
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            magnification_filter: Clutter.ScalingFilter.NEAREST,
        });
        this._paper = new St.Bin({
            style_class: 'satchel-qr-paper',
            x_align: Clutter.ActorAlign.CENTER,
            child: this._code,
        });
        this.actor.add_child(this._paper);

        this._caption = new St.Label({
            style_class: 'satchel-qr-caption',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._caption.clutter_text.set({
            ellipsize: Pango.EllipsizeMode.NONE,
            line_wrap: true,
            line_alignment: Pango.Alignment.CENTER,
        });
        this.actor.add_child(this._caption);
    }

    // `side` is the room there is, in CSS pixels. Large codes take more.
    async show(text, title, side) {
        this.clear();
        this._setSide(side);
        this._paper.show();
        this._setCaption(title, true);

        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;
        const code = await generate(text, cancellable);
        if (cancellable.is_cancelled())
            return;

        if (code) {
            this._draw(code, side);
        } else {
            this._paper.hide();
            this._setCaption(_('This text is too long for a QR code'), false);
        }
        this._onResize();
    }

    clear() {
        this._cancellable?.cancel();
        this._cancellable = null;
        this._code.content = null;
    }

    _setSide(side) {
        this.side = side;
        this._paper.style = `width: ${side}px; height: ${side}px;`;
    }

    _setCaption(text, singleLine) {
        this._caption.text = text;
        this._caption.clutter_text.ellipsize = singleLine
            ? Pango.EllipsizeMode.END : Pango.EllipsizeMode.NONE;
    }

    // Every module takes the same whole number of pixels, so that all edges are
    // sharp.
    _draw({pixels, count}, side) {
        const resourceScale = global.stage.get_resource_scale();
        // Pixels of the screen for one CSS pixel.
        const scale = resourceScale *
            St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const total = count + 2 * QUIET_ZONE;
        const module = Math.max(Math.ceil(MIN_MODULE * scale),
            Math.floor((side - CORNERS) * scale / total));
        this._setSide(Math.max(side, Math.ceil(module * total / scale) + CORNERS));

        const content = St.ImageContent.new_with_preferred_size(count, count);
        content.set_bytes(
            global.stage.context.get_backend().get_cogl_context(),
            pixels, Cogl.PixelFormat.RGBA_8888, count, count, count * 4);
        this._code.content = content;
        const size = module * count / resourceScale;
        this._code.set_size(size, size);
    }
}

// Returns one pixel per module, or null when the text does not fit. The errors
// are dropped because their message repeats the whole text.
async function generate(text, cancellable) {
    if (text.length > MAX_BYTES)
        return null;

    const white = new GnomeQR.Color({red: 255, green: 255, blue: 255, alpha: 255});
    const black = new GnomeQR.Color({red: 0, green: 0, blue: 0, alpha: 255});
    for (const level of [GnomeQR.EccLevel.MEDIUM, GnomeQR.EccLevel.LOW]) {
        try {
            const [pixels, count] = await GnomeQR.generate_qr_code_async(text, 0,
                white, black, GnomeQR.PixelFormat.RGBA_8888, level, cancellable);
            return {pixels, count};
        } catch {
            if (cancellable.is_cancelled())
                return null;
        }
    }
    return null;
}
