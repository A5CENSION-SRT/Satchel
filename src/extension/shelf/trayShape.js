// SPDX-License-Identifier: GPL-3.0-or-later

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gsk from 'gi://Gsk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';

// How far the curves that lead into the top bar reach out on each side.
const FLARE = 40;
const CORNER = 60;
// The handles of the curves, as a share of their size. A circle has 0.45; less
// makes the sides flow into the curve instead of bending into it.
const HUG = 0.22;
const RESIZE_TIME = 200;

// Draws the tray as if it grew out of the top bar: curved outwards at the top,
// where it meets the bar, and rounded at the bottom. When its content needs more
// or less height, it grows or shrinks to that smoothly.
export const TrayShape = GObject.registerClass(
class TrayShape extends Adw.Bin {
    constructor(child) {
        child.margin_start = FLARE;
        child.margin_end = FLARE;
        // Without a layout manager, the functions below are asked.
        super({child, layout_manager: null, overflow: Gtk.Overflow.HIDDEN});
        this._color = new Gdk.RGBA({alpha: 1});
        this._goal = 0;
        this._height = 0;
        this._resize = new Adw.TimedAnimation({
            widget: this,
            duration: RESIZE_TIME,
            easing: Adw.Easing.EASE_OUT_QUAD,
            target: Adw.CallbackAnimationTarget.new(height => {
                this._height = Math.round(height);
                this.queue_resize();
            }),
        });
    }

    // The width never changes, so the height does not depend on it.
    vfunc_measure(orientation, _forSize) {
        const [min, natural] = this.child.measure(orientation, -1);
        if (orientation === Gtk.Orientation.HORIZONTAL)
            return [min, natural, -1, -1];
        if (natural !== this._goal) {
            this._goal = natural;
            // Nothing can move while it is out of sight, or be started while the
            // window is being measured.
            if (this.get_mapped())
                GLib.idle_add_once(GLib.PRIORITY_HIGH_IDLE, () => this._startResize());
            else
                this._height = natural;
        }
        return [this._height, this._height, -1, -1];
    }

    vfunc_size_allocate(width, height, baseline) {
        this.child.allocate(width, Math.max(height, this._goal), baseline, null);
    }

    _startResize() {
        this._resize.value_from = this._height;
        this._resize.value_to = this._goal;
        this._resize.play();
    }

    setColor(color) {
        this._color.parse(color);
        this.queue_draw();
    }

    vfunc_snapshot(snapshot) {
        const width = this.get_width();
        const height = this.get_height();
        const left = FLARE;
        const right = width - FLARE;

        // An empty tray is lower than its curves are high.
        const scale = Math.min(1, height / (FLARE + CORNER));
        const flare = FLARE * scale;
        const corner = CORNER * scale;

        const path = new Gsk.PathBuilder();
        path.move_to(0, 0);
        path.cubic_to(left * (1 - HUG), 0, left, flare * HUG, left, flare);
        path.line_to(left, height - corner);
        path.cubic_to(left, height - corner * HUG,
            left + corner * HUG, height, left + corner, height);
        path.line_to(right - corner, height);
        path.cubic_to(right - corner * HUG, height,
            right, height - corner * HUG, right, height - corner);
        path.line_to(right, flare);
        path.cubic_to(right, flare * HUG, right + FLARE * HUG, 0, width, 0);
        path.close();
        snapshot.append_fill(path.to_path(), Gsk.FillRule.WINDING, this._color);

        super.vfunc_snapshot(snapshot);
    }
});
