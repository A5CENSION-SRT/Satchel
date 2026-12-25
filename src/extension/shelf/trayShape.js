// SPDX-License-Identifier: GPL-3.0-or-later

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import GObject from 'gi://GObject';
import Gsk from 'gi://Gsk?version=4.0';

// How far the curves that lead into the top bar reach out on each side.
const FLARE = 40;
const CORNER = 60;
// The handles of the curves, as a share of their size. A circle has 0.45; less
// makes the sides flow into the curve instead of bending into it.
const HUG = 0.22;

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
