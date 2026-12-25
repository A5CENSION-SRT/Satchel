// SPDX-License-Identifier: GPL-3.0-or-later

import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import {PressureBarrier} from 'resource:///org/gnome/shell/ui/layout.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const REACH = 200;
// The same as in Ubuntu's dock: pixels, within this many milliseconds.
const PUSH_DISTANCE = 100;
const PUSH_TIME = 250;

// The part of the top bar around the clock. The pointer can rest there, or push against
// the edge of the screen, as for a hidden dock.
export class ClockArea {
    constructor({onPointed, onPushed, onClicked}) {
        this._onPointed = onPointed;
        this._onPushed = onPushed;
        this._onClicked = onClicked;
        this._isPointed = false;
        this.reach = REACH;

        Main.panel.connectObject('captured-event',
            (_panel, event) => this._onBarEvent(event), this);
        this._calendar = Main.panel.statusArea.dateMenu?.menu;
        this._calendar?.connectObject('open-state-changed', () => this._onCalendarToggled(), this);

        this._barrier = null;
        this._pressure = new PressureBarrier(PUSH_DISTANCE, PUSH_TIME, Shell.ActionMode.NORMAL);
        this._pressure.connect('trigger', () => {
            if (!Main.layoutManager.primaryMonitor.inFullscreen)
                this._onPushed();
        });
        Main.layoutManager.connectObject('monitors-changed', () => this._placeBarrier(), this);
        this._placeBarrier();
    }

    destroy() {
        Main.panel.disconnectObject(this);
        this._calendar?.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._removeBarrier();
        this._pressure.destroy();
    }

    resetReach() {
        this.reach = REACH;
    }

    _placeBarrier() {
        this._removeBarrier();
        const {primaryMonitor: monitor, monitors} = Main.layoutManager;
        if (!monitor)
            return;
        const middle = monitor.x + monitor.width / 2;
        const isScreenAbove = monitors.some(({x, y, width, height}) =>
            y + height === monitor.y && x <= middle && middle < x + width);
        if (isScreenAbove)
            return;
        this._barrier = new Meta.Barrier({
            backend: global.backend,
            x1: middle - REACH,
            x2: middle + REACH,
            y1: monitor.y,
            y2: monitor.y,
            directions: Meta.BarrierDirection.POSITIVE_Y,
        });
        this._pressure.addBarrier(this._barrier);
    }

    _removeBarrier() {
        if (!this._barrier)
            return;
        this._pressure.removeBarrier(this._barrier);
        this._barrier.destroy();
        this._barrier = null;
    }

    _onBarEvent(event) {
        const type = event.type();
        if (type === Clutter.EventType.MOTION)
            this._setPointed(this._contains(event.get_coords()[0]));
        else if (type === Clutter.EventType.LEAVE && !Main.panel.contains(event.get_related()))
            this._setPointed(false);
        else if (type === Clutter.EventType.BUTTON_PRESS && this._isPointed)
            this._onClicked();
        return Clutter.EVENT_PROPAGATE;
    }

    _setPointed(isPointed) {
        if (isPointed === this._isPointed)
            return;
        this._isPointed = isPointed;
        this._onPointed(isPointed);
    }

    // The open calendar hides the pointer from the bar. One that is still here afterwards
    // has not come back for the shelf.
    _onCalendarToggled() {
        const [x, y] = global.get_pointer();
        const top = Main.layoutManager.primaryMonitor?.y ?? 0;
        this._isPointed = this._contains(x) && y >= top && y < top + Main.panel.height;
    }

    _contains(x) {
        const {x: left, width} = Main.layoutManager.primaryMonitor ?? {};
        return Math.abs(x - left - width / 2) < this.reach;
    }
}
