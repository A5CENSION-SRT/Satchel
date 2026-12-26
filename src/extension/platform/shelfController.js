// SPDX-License-Identifier: GPL-3.0-or-later

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {getBarLook, isBarSeeThrough} from './barLook.js';
import {ClockArea} from './clockArea.js';
import {addGlass, getGlassLook, isGlassBlurred} from './glass.js';
import {tell} from './messages.js';
import {prefersLessMotion} from './motion.js';
import {Timeouts} from './timeouts.js';

Gio._promisify(Gio.OutputStream.prototype, 'write_all_async');

// How close a drag has to come to the bar.
const DRAG_REACH = 60;

const GROW_TIME = 200;
const SHRINK_TIME = 150;
const CLOSED_WIDTH = 0.7;

// Half of the width of the tray.
const TRAY_REACH = 350;

// Not at login, when everything else starts.
const WARM_UP_DELAY = 3000;
const BLUR_TIMEOUT = 500;
const OPEN_TIMEOUT = 10 * 1000;
// Then a helper that is not needed is stopped, to free its 65 MB of memory.
const IDLE_TIME = 5 * 60 * 1000;
const MAX_CRASHES = 2;

function contains(rect, x, y, margin) {
    return x >= rect.x - margin && x < rect.x + rect.width + margin &&
        y >= rect.y - margin && y < rect.y + rect.height + margin;
}

// Starts the shelf window, shelf/shelf.js, and decides when and where it shows.
export class ShelfController {
    // `callbacks`: onPaste(uris, copyOnly), onNote(text) for a text that was dropped,
    // onOpenNote(id) and onCount(count).
    constructor({extensionPath, settings, idleTime = IDLE_TIME, ...callbacks}) {
        this._script = GLib.build_filenamev([extensionPath, 'shelf', 'shelf.js']);
        this._settings = settings;
        this._callbacks = callbacks;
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
        // [{id, text}], or null until the store is loaded.
        this._notes = null;
        this._barLook = null;
        // Remembered for the next opening, to start with the right colour.
        this._isBlurred = false;

        this._clockArea = new ClockArea({
            onPointed: isPointed => this._onClockPointed(isPointed),
            onPushed: () => this._onClockPushed(),
            // A click there is meant for the calendar.
            onClicked: () => this.hide(),
        });
        if (settings.get_boolean('shelf-on-hover'))
            this._timeouts.start('warm-up', WARM_UP_DELAY, () => this._ensureHelper());

        global.backend.get_dnd().connectObject(
            'dnd-enter', () => this._onDragEnter(),
            'dnd-position-change', (_dnd, x, y) => this._onDragMotion(x, y),
            'dnd-leave', () => this._onDragLeave(),
            this);
        Main.layoutManager.connectObject('monitors-changed', () => this._centre(), this);
        global.display.connectObject('window-created',
            (_display, window) => this._onWindowCreated(window), this);
    }

    destroy() {
        this._cancellable.cancel();
        global.backend.get_dnd().disconnectObject(this);
        global.display.disconnectObject(this);
        this._clockArea.destroy();
        Main.layoutManager.disconnectObject(this);
        this._isOpen = false;
        this._stopHelper();
        this._previousFocus = null;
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
        for (const name of ['hide', 'hover', 'open', 'check-blur'])
            this._timeouts.stop(name);
        const wasOpen = this._isOpen;
        this._isOpen = false;
        this._clockArea.resetReach();
        if (wasOpen && this._window) {
            this._returnFocus();
            this._shrink();
        }
        this._scheduleStop();
    }

    // `notes` is [{id, text}].
    setNotes(notes) {
        if (JSON.stringify(notes) === JSON.stringify(this._notes))
            return;
        this._notes = notes;
        if (this._helper?.isReady)
            this._send({cmd: 'notes', notes});
    }

    // `images` is [{path, mime}].
    put({uris = [], images = []}) {
        this._ensureHelper();
        if (!this._helper)
            this._explainFailure(true);
        this._send({cmd: 'add', uris, images});
    }

    get _opensOnHover() {
        return this._settings.get_boolean('shelf-on-hover') && !this._isDragging &&
            !Main.overview.visible;
    }

    _onClockPointed(isPointed) {
        const isWanted = isPointed && this._opensOnHover;
        this._setHold('clock', isWanted);
        this._timeouts.stop('hover');
        if (isWanted && !this._isOpen) {
            this._ensureHelper();
            this._timeouts.start('hover', this._settings.get_int('shelf-open-delay'),
                () => this._open(Main.layoutManager.primaryIndex));
        }
    }

    _onClockPushed() {
        if (!this._opensOnHover || this._isOpen)
            return;
        this._timeouts.stop('hover');
        this._setHold('clock', true);
        this._open(Main.layoutManager.primaryIndex);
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
            this._timeouts.start('hide', this._settings.get_int('shelf-close-delay'),
                () => this.hide());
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
        // Along the whole tray, so that the pointer can move above it.
        this._clockArea.reach = TRAY_REACH;
        if (this._window) {
            this._grow();
            return;
        }
        getBarLook(Main.layoutManager.monitors[monitorIndex]).then(look => {
            if (!this._isOpen || !this._helper)
                return;
            this._barLook = look;
            this._send({cmd: 'show', ...this._getLook()});
        }).catch(logError);
        this._timeouts.start('open', OPEN_TIMEOUT, () => {
            this._helper.isReady = false;
            this._helper.process.force_exit();
        });
    }

    // Only once, and only to a user who asked for the shelf: a drag must not be
    // interrupted.
    _explainFailure(isAskedFor = this._holds.has('user')) {
        if (this._hasExplained || !isAskedFor)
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

    // Stops the helper after a while without use, unless the pointer can open the shelf,
    // which has to happen at once. What was copied from it lasts only as long as it runs.
    _scheduleStop() {
        const isNeeded = this._isOpen || this._isDragging ||
            this._settings.get_boolean('shelf-on-hover') || this._helper?.ownsClipboard;
        if (this._helper && !isNeeded)
            this._timeouts.start('idle', this._idleTime, () => this._stopHelper());
        else
            this._timeouts.stop('idle');
    }

    _onEvent({event, count, active, uris, text, id}) {
        switch (event) {
        case 'count':
            if (!this._helper.isReady && this._notes)
                this._send({cmd: 'notes', notes: this._notes});
            this._helper.isReady = true;
            this._callbacks.onCount?.(count);
            this._scheduleStop();
            break;
        case 'note':
            this._callbacks.onNote(text);
            break;
        case 'open-note':
            this.hide();
            this._callbacks.onOpenNote(id);
            break;
        case 'press':
            this._sendModifiers();
            break;
        case 'keyboard':
            this._onKeyboardWanted(active);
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
            this._callbacks.onPaste(uris, Boolean(this._window?.has_focus()));
            break;
        case 'close':
            this.hide();
            break;
        }
    }

    // The keyboard belongs to the app behind the tray, so only the Shell knows them.
    _sendModifiers() {
        const [, , state] = global.get_pointer();
        this._send({
            cmd: 'modifiers',
            shift: (state & Clutter.ModifierType.SHIFT_MASK) !== 0,
            ctrl: (state & Clutter.ModifierType.CONTROL_MASK) !== 0,
        });
    }

    // To answer a question, write a note or read the clipboard.
    _onKeyboardWanted(isWanted) {
        this._setHold('keyboard', isWanted);
        if (isWanted)
            this._takeFocus();
        else if (!this._holds.has('user'))
            this._returnFocus();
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
            if (this._settings.get_boolean('shelf-blur') && isBarSeeThrough())
                this._addGlass(actor);
            else
                this._onBlurred(false);
            if (this._isOpen)
                this._grow();
            else
                this._shrink();
        });
    }

    _addGlass(windowActor) {
        const glass = addGlass(windowActor, isBlurred => this._onBlurred(isBlurred));
        // Blur my Shell can have been turned off since the last time.
        this._timeouts.start('check-blur', BLUR_TIMEOUT,
            () => this._onBlurred(isGlassBlurred(glass)));
    }

    _onBlurred(isBlurred) {
        if (isBlurred === this._isBlurred || !this._isOpen)
            return;
        this._isBlurred = isBlurred;
        this._send({cmd: 'look', ...this._getLook()});
    }

    _getLook() {
        return this._isBlurred ? getGlassLook(this._barLook.dark) : this._barLook;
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
        const isOnPurpose = (this._holds.has('user') || this._holds.has('keyboard')) &&
            !this._isDragging;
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
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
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
