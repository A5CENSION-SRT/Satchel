// SPDX-License-Identifier: GPL-3.0-or-later

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import GObject from 'gi://GObject';
import Gsk from 'gi://Gsk?version=4.0';

// How far the curves that lead into the top bar reach out on each side.
const FLARE = 22;
const CORNER = 30;

// Draws the tray as if it grew out of the top bar: curved outwards at the top,
// where it meets the bar, and rounded at the bottom.
export const TrayShape = GObject.registerClass(
class TrayShape extends Adw.Bin {
    constructor(child) {
        child.margin_start = FLARE;
        child.margin_end = FLARE;
        super({child});
        this._color = new Gdk.RGBA({alpha: 1});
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

        const path = new Gsk.PathBuilder();
        path.move_to(0, 0);
        path.arc_to(left, 0, left, FLARE);
        path.line_to(left, height - CORNER);
        path.arc_to(left, height, left + CORNER, height);
        path.line_to(right - CORNER, height);
        path.arc_to(right, height, right, height - CORNER);
        path.line_to(right, FLARE);
        path.arc_to(right, 0, width, 0);
        path.close();
        snapshot.append_fill(path.to_path(), Gsk.FillRule.WINDING, this._color);

        super.vfunc_snapshot(snapshot);
    }
});
