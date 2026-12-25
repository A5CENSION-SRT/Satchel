// SPDX-License-Identifier: GPL-3.0-or-later

import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import {tell} from './messages.js';
import {prefersLessMotion} from './motion.js';

Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(Gio.OutputStream.prototype, 'write_all_async');
Gio._promisify(Shell.Screenshot.prototype, 'pick_color');

const TRIGGER_DISTANCE = 60;
const GROW_TIME = 320;
const SHRINK_TIME = 200;
// How wide the tray is, compared to its full width, when it leaves the bar.
const START_WIDTH = 0.7;
const HIDE_DELAY = 900;
const HOVER_DELAY = 180;
// The part of the bar that opens the tray, to each side of its middle.
const CLOCK_REACH = 200;
// GTK can take some seconds to start on a busy computer.
const OPEN_TIMEOUT = 10000;
// Hidden, the helper uses no CPU but about 65 MB of memory. So it stops after this
// time when the shelf is empty. With items it stays, to open without a delay.
const IDLE_TIME = 5 * 60 * 1000;
// One restart after a crash; a helper that crashes twice stays off.
const MAX_CRASHES = 2;

function contains(rect, x, y, margin) {
    return x >= rect.x - margin && x < rect.x + rect.width + margin &&
        y >= rect.y - margin && y < rect.y + rect.height + margin;
}

// How bright a colour looks, from 0 to 1, as defined for web contrast.
function luminance(rgb) {
    const [r, g, b] = rgb.map(value => (value / 255) ** 2.2);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// The colour of the top bar, for the tray to match. When another extension makes
// the bar see-through, it can have many colours. Then the one on which text is
// easiest to read is taken from the screen, and shifted as far as is needed.
async function getBarLook(monitor) {
    const node = Main.panel.get_theme_node();
    const text = node.get_foreground_color();
    const dark = luminance([text.red, text.green, text.blue]) > 0.5;
    let color = node.get_background_color();
    if (color.alpha < 255) {
        // On both sides of the clock.
        const x = monitor.x + Math.round(monitor.width / 2);
        const y = monitor.y + Math.round(Main.panel.height / 2);
        try {
            const colors = await Promise.all([-300, -100, 100, 300].map(
                offset => new Shell.Screenshot().pick_color(x + offset, y)));
            const score = ([{red, green, blue}]) => luminance([red, green, blue]);
            colors.sort((a, b) => dark ? score(a) - score(b) : score(b) - score(a));
            [[color]] = colors;
        } catch {
            // The colour of the theme does as well, just less smoothly.
        }
    }

    let rgb = [color.red, color.green, color.blue];
    while (dark ? luminance(rgb) > 0.14 : luminance(rgb) < 0.5) {
        // It fades to grey on the way, as a dark yellow, for example, is olive.
        const grey = (rgb[0] + rgb[1] + rgb[2]) / 3;
        rgb = rgb.map(value => value * 0.9 + grey * 0.1)
            .map(value => dark ? value * 0.95 : 255 - (255 - value) * 0.95);
    }
    return {color: `rgb(${rgb.map(Math.round).join()})`, dark};
}

// Runs the shelf window (shelf/shelf.js) and decides when and where it shows.
export class ShelfController {
    // onPaste gets the addresses to paste, and whether they can only be copied.
    constructor({extensionPath, settings, onPaste, idleTime = IDLE_TIME}) {
        this._script = GLib.build_filenamev([extensionPath, 'shelf', 'shelf.js']);
        this._settings = settings;
        this._onPaste = onPaste;
        this._idleTime = idleTime;
        this._cancellable = new Gio.Cancellable();

        this._helper = null;
        this._crashes = 0;
        this._window = null;
        this._explained = false;

        this._isOpen = false;
        this._monitor = 0;
        this._dragging = false;
        this._previousFocus = null;
        // Reasons to keep the tray open. It hides shortly after the last one ends.
        this._holds = new Set();
        this._hideId = 0;
        this._hoverId = 0;
        this._openId = 0;
        this._idleId = 0;
        this._dragArmed = false;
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
        // The pointer seems to leave the bar while the calendar is open. If it is
        // still at the clock afterwards, it has not come back for the shelf.
        this._calendar = Main.panel.statusArea.dateMenu?.menu;
        this._calendar?.connectObject('open-state-changed', () => {
            const [x, y] = global.get_pointer();
            const top = Main.layoutManager.primaryMonitor?.y ?? 0;
            this._isAtClock = this._isClockAt(x) && y >= top && y < top + Main.panel.height;
        }, this);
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
        this._clearTimeouts();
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
        this._clearTimeouts();
        const wasOpen = this._isOpen;
        this._isOpen = false;
        if (wasOpen && this._window) {
            this._returnFocus();
            this._shrink();
        }
        this._watchIdle();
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
        this._watchIdle();
    }

    // Shows the badge after login, and starts the helper only when there are items.
    async _loadCount() {
        const file = Gio.File.new_for_path(
            GLib.build_filenamev([GLib.get_user_data_dir(), 'satchel', 'shelf.json']));
        try {
            const [contents] = await file.load_contents_async(this._cancellable);
            // The helper's own count is newer.
            if (this._helper)
                return;
            this._setCount(JSON.parse(new TextDecoder().decode(contents)).uris.length);
            if (this._badge.visible)
                this._ensureHelper();
        } catch {
            // Nothing saved yet. The helper reports and handles a broken file.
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

    // The pointer near the clock opens the tray when there is something on it. A
    // click is meant for the bar, such as for the calendar, and closes it until
    // the pointer comes back.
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
            this._onHover('clock', isAtClock && this._badge.visible && !this._dragging &&
                !Main.overview.visible && this._settings.get_boolean('shelf-on-hover'));
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _isClockAt(x) {
        const {x: left, width} = Main.layoutManager.primaryMonitor ?? {};
        return Math.abs(x - left - width / 2) < CLOCK_REACH;
    }

    _onHover(reason, active) {
        this._setHold(reason, active);
        if (this._hoverId) {
            GLib.source_remove(this._hoverId);
            this._hoverId = 0;
        }
        if (active && !this._isOpen) {
            // It starts while the pointer still has to prove that it stays.
            this._ensureHelper();
            this._watchIdle();
            this._hoverId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, HOVER_DELAY, () => {
                this._hoverId = 0;
                this._open(Main.layoutManager.primaryIndex);
            });
        }
    }

    _onDragEnter() {
        this._dragging = true;
        this._watchIdle();
        this._dragArmed = false;
        // Started now, so that the window is ready when the drag reaches the bar.
        if (this._settings.get_boolean('shelf-on-drag'))
            this._ensureHelper();
    }

    _onDragLeave() {
        this._dragging = false;
        this._setHold('drag-near', false);
        this._watchIdle();
    }

    _onDragMotion(x, y) {
        if (this._holds.has('drag-out') || Main.overview.visible)
            return;

        if (this._isOpen && this._window &&
            contains(this._window.get_frame_rect(), x, y, TRIGGER_DISTANCE)) {
            this._setHold('drag-near', true);
            return;
        }

        const monitor = this._monitorAt(x, y);
        const {y: top} = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const near = y < top + TRIGGER_DISTANCE;
        // A drag that starts next to the bar, such as a browser tab, has to
        // move away or onto the bar first. Otherwise the tray would cover the
        // tabs that are being sorted.
        if (!near || y < top)
            this._dragArmed = true;

        // The whole width of the bar counts, so that an open tray stays while
        // the drag moves along the bar towards it.
        const trigger = near && this._dragArmed && !monitor.inFullscreen &&
            (!this._isOpen || monitor.index === this._monitor) &&
            this._settings.get_boolean('shelf-on-drag');
        this._setHold('drag-near', trigger);
        if (trigger && !this._isOpen)
            this._open(monitor.index);
    }

    _monitorAt(x, y) {
        const {monitors, primaryMonitor} = Main.layoutManager;
        return monitors.find(monitor => contains(monitor, x, y, 0)) ?? primaryMonitor;
    }

    _setHold(reason, active) {
        // Lights up the drop area.
        if (reason === 'drag-near' && active !== this._holds.has(reason))
            this._send({cmd: 'near', active});

        if (active)
            this._holds.add(reason);
        else
            this._holds.delete(reason);

        if (this._hideId) {
            GLib.source_remove(this._hideId);
            this._hideId = 0;
        }
        if (this._isOpen && this._holds.size === 0) {
            this._hideId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, HIDE_DELAY, () => {
                this._hideId = 0;
                this.hide();
            });
        }
    }

    _clearTimeouts() {
        for (const id of ['_hideId', '_hoverId', '_openId', '_idleId']) {
            if (this[id])
                GLib.source_remove(this[id]);
            this[id] = 0;
        }
    }

    _open(monitor) {
        this._ensureHelper();
        if (!this._helper) {
            this._explain();
            this._holds.clear();
            return;
        }
        if (this._isOpen) {
            this._takeFocus();
            return;
        }
        this._isOpen = true;
        this._watchIdle();
        this._monitor = monitor;
        // A click on the tray can take the focus as well.
        this._previousFocus = global.display.focus_window;
        if (this._window) {
            this._grow();
            return;
        }
        getBarLook(Main.layoutManager.monitors[monitor]).then(look => {
            // It may have been closed again in the meantime.
            if (this._isOpen && this._helper)
                this._send({cmd: 'show', ...look});
        }).catch(logError);
        this._openId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, OPEN_TIMEOUT, () => {
            this._openId = 0;
            this._helper.isReady = false;
            this._helper.process.force_exit();
        });
    }

    // Tells the user why the shelf does not open, once and only when they
    // asked for it. A drag must not be interrupted by this.
    _explain() {
        if (this._explained || !this._holds.has('user'))
            return;
        this._explained = true;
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
            // The launcher holds a copy of the helper's Wayland socket. While that
            // is open, the window of a stopped helper would stay on the screen.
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
            // destroy() may have run while a finished read was waiting.
            if (this._helper !== helper)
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

    // It crashed, or could not start.
    _onHelperStopped() {
        // Without GTK, for example, another try would fail the same way.
        this._crashes = this._helper.isReady ? this._crashes + 1 : MAX_CRASHES;
        this._helper = null;
        this._window = null;
        if (this._crashes === MAX_CRASHES)
            this._explain();
        this.hide();
    }

    // It saves every change at once, so it can be stopped at any time.
    _stopHelper() {
        this._helper?.process.force_exit();
        this._helper = null;
        this._window?.disconnectObject(this);
        this._window = null;
    }

    // Stops a helper that has had nothing to do for a while. Items copied from
    // the shelf stay on the clipboard only as long as it runs.
    _watchIdle() {
        if (this._idleId) {
            GLib.source_remove(this._idleId);
            this._idleId = 0;
        }
        if (!this._helper || this._isOpen || this._dragging || this._badge.visible ||
            this._helper.ownsClipboard)
            return;
        this._idleId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, this._idleTime, () => {
            this._idleId = 0;
            this._stopHelper();
        });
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
            this._watchIdle();
            break;
        case 'paste':
            this.hide();
            // Without another window, the tray keeps the focus until it is gone.
            this._onPaste(uris, Boolean(this._window?.has_focus()));
            break;
        case 'close':
            this.hide();
            break;
        }
    }

    // Writes one after the other, since a stream allows one pending write.
    _send(command) {
        const helper = this._helper;
        if (!helper)
            return;
        const bytes = new TextEncoder().encode(`${JSON.stringify(command)}\n`);
        helper.written = helper.written
            .then(() => helper.process.get_stdin_pipe().write_all_async(
                bytes, GLib.PRIORITY_DEFAULT, this._cancellable))
            .catch(() => {}); // The helper is gone, which _readEvents() handles.
    }

    _onWindowCreated(window) {
        // Tooltips belong to the helper too, but have another type.
        if (!this._helper?.client.owns_window(window) ||
            window.window_type !== Meta.WindowType.NORMAL)
            return;

        // Dock windows stay out of the overview and Alt+Tab, and take no focus
        // by themselves.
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
            if (this._openId) {
                GLib.source_remove(this._openId);
                this._openId = 0;
            }
            actor.set_pivot_point(0.5, 0);
            actor.set(this._getClosedLook());
            if (this._isOpen)
                this._grow();
            else
                this._shrink();
        });
    }

    // Under the clock, which is in the middle of the monitor and not of the
    // work area, that a dock can make narrower on one side.
    _centre() {
        const monitor = Main.layoutManager.monitors[this._monitor];
        if (!monitor || !this._window)
            return;
        const {width} = this._window.get_frame_rect();
        const {y} = Main.layoutManager.getWorkAreaForMonitor(this._monitor);
        this._window.move_frame(false, monitor.x + Math.round((monitor.width - width) / 2), y);
    }

    // Only when the user opened the tray on purpose, and never during a drag.
    _takeFocus() {
        if (!this._holds.has('user') || this._dragging || !this._window || this._window.has_focus())
            return;
        this._previousFocus = global.display.focus_window;
        this._window.focus(global.get_current_time());
    }

    _returnFocus() {
        const window = this._previousFocus;
        this._previousFocus = null;
        // It can be closed, minimized or on another workspace by now. Then
        // Mutter chooses a window when the tray has gone.
        if (this._window.has_focus() && window?.get_compositor_private()?.visible)
            window.focus(global.get_current_time());
    }

    // The tray grows out of the bar, and goes back into it. With less motion it
    // fades.
    _getClosedLook() {
        return prefersLessMotion()
            ? {scale_x: 1, scale_y: 1, opacity: 0} : {scale_x: START_WIDTH, scale_y: 0, opacity: 255};
    }

    // What is on it would be squashed on the way, so it fades in and out itself.
    _grow() {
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
            // As for the Shell's keyboard and dash, which leave the screen as well.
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
