// SPDX-License-Identifier: GPL-3.0-or-later

import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import {getBarLook} from './barLook.js';
import {tell} from './messages.js';
import {prefersLessMotion} from './motion.js';
import {Timeouts} from './timeouts.js';

Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(Gio.OutputStream.prototype, 'write_all_async');

// How close a drag has to come to the bar, and the pointer to the clock.
const DRAG_REACH = 60;
const CLOCK_REACH = 200;

const GROW_TIME = 320;
const SHRINK_TIME = 200;
const CLOSED_WIDTH = 0.7;

const HOVER_DELAY = 180;
const HIDE_DELAY = 900;
const OPEN_TIMEOUT = 10 * 1000;
// Then a helper without items is stopped, to free its 65 MB of memory.
const IDLE_TIME = 5 * 60 * 1000;
const MAX_CRASHES = 2;

function contains(rect, x, y, margin) {
    return x >= rect.x - margin && x < rect.x + rect.width + margin &&
        y >= rect.y - margin && y < rect.y + rect.height + margin;
}

// Starts the shelf window, shelf/shelf.js, and decides when and where it shows.
export class ShelfController {
    // `onPaste(uris, copyOnly)` is called when items are to be pasted.
    constructor({extensionPath, settings, onPaste, idleTime = IDLE_TIME}) {
        this._script = GLib.build_filenamev([extensionPath, 'shelf', 'shelf.js']);
        this._settings = settings;
        this._onPaste = onPaste;
        this._idleTime = idleTime;
        this._cancellable = new Gio.Cancellable();

        this._helper = null;
        this._crashes = 0;
        this._window = null;
        this._hasExplained = false;
        this._timeouts = new Timeouts();

        this._isOpen = false;
        this._monitorIndex = 0;
        this._previousFocus = null;
        // Reasons to keep the tray open. It hides shortly after the last one ends.
        this._holds = new Set();
        this._isDragging = false;
        this._canDragOpen = false;
        this._isAtClock = false;

        this._createBadge();
        this._loadCount();

        global.backend.get_dnd().connectObject(
            'dnd-enter', () => this._onDragEnter(),
            'dnd-position-change', (_dnd, x, y) => this._onDragMotion(x, y),
            'dnd-leave', () => this._onDragLeave(),
            this);
        Main.panel.connectObject('captured-event',
            (_panel, event) => this._onBarEvent(event), this);
        this._calendar = Main.panel.statusArea.dateMenu?.menu;
        this._calendar?.connectObject('open-state-changed', () => this._onCalendarToggled(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this._centre(), this);
        global.display.connectObject('window-created',
            (_display, window) => this._onWindowCreated(window), this);
    }

    destroy() {
        this._cancellable.cancel();
        global.backend.get_dnd().disconnectObject(this);
        global.display.disconnectObject(this);
        Main.panel.disconnectObject(this);
        this._calendar?.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._isOpen = false;
        this._stopHelper();
        this._previousFocus = null;
        this._badge.destroy();
        this._timeouts.stopAll();
    }

    toggle() {
        if (this._isOpen)
            this.hide();
        else
            this.show();
    }

    // Stays open until hide(), toggle() or the close button.
    show() {
        this._holds.add('user');
        const [x, y] = global.get_pointer();
        this._open(this._monitorAt(x, y).index);
    }

    hide() {
        this._setHold('drag-near', false);
        this._holds.clear();
        this._timeouts.stopAll();
        const wasOpen = this._isOpen;
        this._isOpen = false;
        if (wasOpen && this._window) {
            this._returnFocus();
            this._shrink();
        }
        this._scheduleStop();
    }

    _createBadge() {
        this._badge = new PanelMenu.Button(0.5, _('Shelf'), true);
        this._badge.add_style_class_name('satchel-indicator');
        this._badge.set({accessible_role: Atk.Role.PUSH_BUTTON, visible: false});

        const box = new St.BoxLayout();
        box.add_child(new St.Icon({
            icon_name: 'folder-documents-symbolic',
            style_class: 'system-status-icon',
        }));
        this._badgeLabel = new St.Label({y_align: Clutter.ActorAlign.CENTER});
        box.add_child(this._badgeLabel);
        this._badge.add_child(box);

        const click = new Clutter.ClickGesture();
        click.connect('recognize', () => this._onBadgeClicked());
        this._badge.add_action(click);
        this._badge.connect('notify::hover', () => this._onHover('badge', this._badge.hover));
        Main.panel.addToStatusArea(`${this._script}-badge`, this._badge);
    }

    _setCount(count) {
        this._badgeLabel.text = `${count}`;
        this._badge.visible = count > 0;
        this._scheduleStop();
    }

    async _loadCount() {
        const file = Gio.File.new_for_path(
            GLib.build_filenamev([GLib.get_user_data_dir(), 'satchel', 'shelf.json']));
        try {
            const [contents] = await file.load_contents_async(this._cancellable);
            const isOutdated = this._helper !== null;
            if (isOutdated)
                return;
            this._setCount(JSON.parse(new TextDecoder().decode(contents)).uris.length);
            if (this._badge.visible)
                this._ensureHelper();
        } catch {
            // Nothing is saved yet, or the file is broken, which the helper handles.
        }
    }

    _onBadgeClicked() {
        if (this._isOpen && this._holds.has('user')) {
            this.hide();
        } else {
            this._holds.add('user');
            this._open(Main.layoutManager.primaryIndex);
        }
    }

    // The pointer near the clock opens a tray with items. A click there is meant for
    // the calendar, so it closes the tray until the pointer comes back.
    _onBarEvent(event) {
        const type = event.type();
        if (type === Clutter.EventType.BUTTON_PRESS) {
            if (this._isAtClock && !this._badge.hover)
                this.hide();
            return Clutter.EVENT_PROPAGATE;
        }

        let isAtClock = this._isAtClock;
        if (type === Clutter.EventType.MOTION) {
            isAtClock = this._isClockAt(event.get_coords()[0]);
        } else if (type === Clutter.EventType.LEAVE) {
            isAtClock &&= Main.panel.contains(event.get_related());
        }
        if (isAtClock !== this._isAtClock) {
            this._isAtClock = isAtClock;
            this._onHover('clock', isAtClock && this._badge.visible && !this._isDragging &&
                !Main.overview.visible && this._settings.get_boolean('shelf-on-hover'));
        }
        return Clutter.EVENT_PROPAGATE;
    }

    // The open calendar hides the pointer from the bar. One that is still at the
    // clock afterwards has not come back for the shelf.
    _onCalendarToggled() {
        const [x, y] = global.get_pointer();
        const top = Main.layoutManager.primaryMonitor?.y ?? 0;
        this._isAtClock = this._isClockAt(x) && y >= top && y < top + Main.panel.height;
    }

    _isClockAt(x) {
        const {x: left, width} = Main.layoutManager.primaryMonitor ?? {};
        return Math.abs(x - left - width / 2) < CLOCK_REACH;
    }

    _onHover(reason, active) {
        this._setHold(reason, active);
        this._timeouts.stop('hover');
        if (active && !this._isOpen) {
            // Started early, to be ready when the pointer has stayed long enough.
            this._ensureHelper();
            this._scheduleStop();
            this._timeouts.start('hover', HOVER_DELAY,
                () => this._open(Main.layoutManager.primaryIndex));
        }
    }

    _onDragEnter() {
        this._isDragging = true;
        this._canDragOpen = false;
        this._scheduleStop();
        if (this._settings.get_boolean('shelf-on-drag'))
            this._ensureHelper();
    }

    _onDragLeave() {
        this._isDragging = false;
        this._setHold('drag-near', false);
        this._scheduleStop();
    }

    _onDragMotion(x, y) {
        if (this._holds.has('drag-out') || Main.overview.visible)
            return;

        if (this._isOpen && this._window &&
            contains(this._window.get_frame_rect(), x, y, DRAG_REACH)) {
            this._setHold('drag-near', true);
            return;
        }

        const monitor = this._monitorAt(x, y);
        const {y: top} = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const isNear = y < top + DRAG_REACH;
        // A browser tab that is being sorted starts near the bar. It has to move
        // away or onto the bar first, or the tray would cover the other tabs.
        if (!isNear || y < top)
            this._canDragOpen = true;

        const holdsOpen = isNear && this._canDragOpen && !monitor.inFullscreen &&
            (!this._isOpen || monitor.index === this._monitorIndex) &&
            this._settings.get_boolean('shelf-on-drag');
        this._setHold('drag-near', holdsOpen);
        if (holdsOpen && !this._isOpen)
            this._open(monitor.index);
    }

    _monitorAt(x, y) {
        const {monitors, primaryMonitor} = Main.layoutManager;
        return monitors.find(monitor => contains(monitor, x, y, 0)) ?? primaryMonitor;
    }

    _setHold(reason, active) {
        if (reason === 'drag-near' && active !== this._holds.has(reason))
            this._send({cmd: 'near', active});

        if (active)
            this._holds.add(reason);
        else
            this._holds.delete(reason);

        this._timeouts.stop('hide');
        if (this._isOpen && this._holds.size === 0)
            this._timeouts.start('hide', HIDE_DELAY, () => this.hide());
    }

    _open(monitorIndex) {
        this._ensureHelper();
        if (!this._helper) {
            this._explainFailure();
            this._holds.clear();
            return;
        }
        if (this._isOpen) {
            this._takeFocus();
            return;
        }
        this._isOpen = true;
        this._scheduleStop();
        this._monitorIndex = monitorIndex;
        this._previousFocus = global.display.focus_window;
        if (this._window) {
            this._grow();
            return;
        }
        getBarLook(Main.layoutManager.monitors[monitorIndex]).then(look => {
            if (this._isOpen && this._helper)
                this._send({cmd: 'show', ...look});
        }).catch(logError);
        this._timeouts.start('open', OPEN_TIMEOUT, () => {
            this._helper.isReady = false;
            this._helper.process.force_exit();
        });
    }

    // Only once, and only to a user who asked for the shelf: a drag must not be
    // interrupted.
    _explainFailure() {
        if (this._hasExplained || !this._holds.has('user'))
            return;
        this._hasExplained = true;
        tell(_('The shelf is unavailable'),
            _('Its window does not start. Check that GJS, GTK 4 and libadwaita are installed.'));
    }

    _ensureHelper() {
        if (this._helper || this._crashes === MAX_CRASHES)
            return;

        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE,
        });
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        try {
            const client = Meta.WaylandClient.new_subprocess(
                global.context, launcher, ['gjs', '-m', this._script]);
            // Its copy of the Wayland socket would keep the window of a stopped
            // helper on the screen.
            launcher.close();
            const process = client.get_subprocess();
            this._helper = {
                client,
                process,
                isReady: false,
                ownsClipboard: false,
                written: Promise.resolve(),
            };
            this._readEvents(this._helper,
                new Gio.DataInputStream({base_stream: process.get_stdout_pipe()}));
        } catch (e) {
            this._crashes = MAX_CRASHES;
            console.warn(`Satchel: the shelf could not be started: ${e.message}`);
        }
    }

    _readEvents(helper, stdout) {
        stdout.read_line_async(GLib.PRIORITY_DEFAULT, this._cancellable, (_stdout, result) => {
            const isStopped = this._helper !== helper;
            if (isStopped)
                return;
            const [line] = stdout.read_line_finish_utf8(result);
            if (line === null) {
                this._onHelperStopped();
                return;
            }
            this._onEvent(JSON.parse(line));
            this._readEvents(helper, stdout);
        });
    }

    _onHelperStopped() {
        // One that never got ready, without GTK for example, would fail again.
        this._crashes = this._helper.isReady ? this._crashes + 1 : MAX_CRASHES;
        this._helper = null;
        this._window = null;
        if (this._crashes === MAX_CRASHES)
            this._explainFailure();
        this.hide();
    }

    _stopHelper() {
        this._helper?.process.force_exit();
        this._helper = null;
        this._window?.disconnectObject(this);
        this._window = null;
    }

    // Stops the helper after a while without use. With items it stays, to open at
    // once, and what was copied from it lasts only as long as it runs.
    _scheduleStop() {
        const isNeeded = this._isOpen || this._isDragging || this._badge.visible ||
            this._helper?.ownsClipboard;
        if (this._helper && !isNeeded)
            this._timeouts.start('idle', this._idleTime, () => this._stopHelper());
        else
            this._timeouts.stop('idle');
    }

    _onEvent({event, count, active, uris}) {
        switch (event) {
        case 'count':
            this._helper.isReady = true;
            this._setCount(count);
            break;
        case 'hover':
            this._setHold('pointer', active);
            break;
        case 'drag':
            this._setHold('drag-out', active);
            break;
        case 'receive':
            this._setHold('receiving', active);
            break;
        case 'clipboard':
            this._helper.ownsClipboard = active;
            this._scheduleStop();
            break;
        case 'paste':
            this.hide();
            this._onPaste(uris, Boolean(this._window?.has_focus()));
            break;
        case 'close':
            this.hide();
            break;
        }
    }

    // A stream allows only one pending write.
    _send(command) {
        const helper = this._helper;
        if (!helper)
            return;
        const bytes = new TextEncoder().encode(`${JSON.stringify(command)}\n`);
        helper.written = helper.written
            .then(() => helper.process.get_stdin_pipe().write_all_async(
                bytes, GLib.PRIORITY_DEFAULT, this._cancellable))
            .catch(() => {}); // _readEvents() handles a helper that is gone.
    }

    _onWindowCreated(window) {
        const isTooltip = window.window_type !== Meta.WindowType.NORMAL;
        if (!this._helper?.client.owns_window(window) || isTooltip)
            return;

        // Docks stay out of the overview and Alt+Tab, and don't take the focus.
        window.set_type(Meta.WindowType.DOCK);
        this._window = window;
        window.connectObject('unmanaged', () => {
            if (this._window === window)
                this._window = null;
        }, 'size-changed', () => this._centre(), this);
        const actor = window.get_compositor_private();
        actor.opacity = 0;
        const id = actor.connect('first-frame', () => {
            actor.disconnect(id);
            if (this._window !== window)
                return;
            this._timeouts.stop('open');
            actor.set_pivot_point(0.5, 0);
            actor.set(this._getClosedLook());
            if (this._isOpen)
                this._grow();
            else
                this._shrink();
        });
    }

    // Under the clock. A dock can move the middle of the work area away from it.
    _centre() {
        const monitor = Main.layoutManager.monitors[this._monitorIndex];
        if (!monitor || !this._window)
            return;
        const {width} = this._window.get_frame_rect();
        const {y} = Main.layoutManager.getWorkAreaForMonitor(this._monitorIndex);
        this._window.move_frame(false, monitor.x + Math.round((monitor.width - width) / 2), y);
    }

    _takeFocus() {
        const isOnPurpose = this._holds.has('user') && !this._isDragging;
        if (!isOnPurpose || !this._window || this._window.has_focus())
            return;
        this._previousFocus = global.display.focus_window;
        this._window.focus(global.get_current_time());
    }

    _returnFocus() {
        const window = this._previousFocus;
        this._previousFocus = null;
        const isInSight = window?.get_compositor_private()?.visible;
        if (this._window.has_focus() && isInSight)
            window.focus(global.get_current_time());
    }

    // The tray grows out of the bar, or fades in for users who prefer less motion.
    _getClosedLook() {
        return prefersLessMotion()
            ? {scale_x: 1, scale_y: 1, opacity: 0}
            : {scale_x: CLOSED_WIDTH, scale_y: 0, opacity: 255};
    }

    _grow() {
        // Scaling would squash the contents, so they fade on their own.
        this._send({cmd: 'contents', active: true});
        this._centre();
        this._takeFocus();
        this._window.get_compositor_private().ease({
            scale_x: 1,
            scale_y: 1,
            opacity: 255,
            duration: GROW_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUINT,
        });
    }

    _shrink() {
        const window = this._window;
        this._send({cmd: 'contents', active: false});
        window.get_compositor_private().ease({
            ...this._getClosedLook(),
            duration: SHRINK_TIME,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => {
                if (this._window !== window || this._isOpen)
                    return;
                this._window = null;
                this._send({cmd: 'hide'});
            },
        });
    }
}
