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

Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(Gio.OutputStream.prototype, 'write_all_async');

const TRIGGER_DISTANCE = 60;
const SLIDE_TIME = 220;
const HIDE_DELAY = 900;
const HOVER_DELAY = 250;
// GTK can take some seconds to start on a busy computer.
const OPEN_TIMEOUT = 10000;
// Hidden, the helper uses no CPU but about 65 MB of memory.
const IDLE_TIME = 5 * 60 * 1000;
// One restart after a crash; a helper that crashes twice stays off.
const MAX_CRASHES = 2;

function contains(rect, x, y, margin) {
    return x >= rect.x - margin && x < rect.x + rect.width + margin &&
        y >= rect.y - margin && y < rect.y + rect.height + margin;
}

// Runs the shelf window (shelf/shelf.js) and decides when and where it shows.
export class ShelfController {
    constructor({extensionPath, settings, idleTime = IDLE_TIME}) {
        this._script = GLib.build_filenamev([extensionPath, 'shelf', 'shelf.js']);
        this._settings = settings;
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

        this._createBadge();
        this._loadCount().catch(logError);

        global.backend.get_dnd().connectObject(
            'dnd-enter', () => this._onDragEnter(),
            'dnd-position-change', (_dnd, x, y) => this._onDragMotion(x, y),
            'dnd-leave', () => this._onDragLeave(),
            this);
        global.display.connectObject('window-created',
            (_display, window) => this._onWindowCreated(window), this);
    }

    destroy() {
        this._cancellable.cancel();
        global.backend.get_dnd().disconnectObject(this);
        global.display.disconnectObject(this);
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
            this._slideOut();
        }
        this._watchIdle();
    }

    _createBadge() {
        this._badge = new PanelMenu.Button(0.5, _('Shelf'), true);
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
        this._badge.connect('notify::hover', () => this._onBadgeHover());
        Main.panel.addToStatusArea(`${this._script}-badge`, this._badge);
    }

    _setCount(count) {
        this._badgeLabel.text = `${count}`;
        this._badge.visible = count > 0;
    }

    // Shows the badge after login without starting the helper.
    async _loadCount() {
        const file = Gio.File.new_for_path(
            GLib.build_filenamev([GLib.get_user_data_dir(), 'satchel', 'shelf.json']));
        try {
            const [contents] = await file.load_contents_async(this._cancellable);
            // The helper's own count is newer.
            if (!this._helper)
                this._setCount(JSON.parse(new TextDecoder().decode(contents)).uris.length);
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

    _onBadgeHover() {
        this._setHold('badge', this._badge.hover);
        if (this._hoverId) {
            GLib.source_remove(this._hoverId);
            this._hoverId = 0;
        }
        if (this._badge.hover && !this._isOpen) {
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
        if (this._window) {
            this._slideIn();
            return;
        }
        this._send({cmd: 'show'});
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
        Main.notify(_('The shelf is unavailable'),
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

    // Stops a helper that has not been needed for a while. Items copied from
    // the shelf stay on the clipboard only as long as it runs.
    _watchIdle() {
        if (this._idleId) {
            GLib.source_remove(this._idleId);
            this._idleId = 0;
        }
        if (!this._helper || this._isOpen || this._dragging || this._helper.ownsClipboard)
            return;
        this._idleId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, this._idleTime, () => {
            this._idleId = 0;
            this._stopHelper();
        });
    }

    _onEvent({event, count, active}) {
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
            actor.translation_y = -window.get_frame_rect().height;
            if (this._isOpen)
                this._slideIn();
            else
                this._slideOut();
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

    _slideIn() {
        this._centre();
        this._takeFocus();
        const actor = this._window.get_compositor_private();
        actor.ease({
            translation_y: 0,
            opacity: 255,
            duration: SLIDE_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
    }

    _slideOut() {
        const window = this._window;
        window.get_compositor_private().ease({
            translation_y: -window.get_frame_rect().height,
            opacity: 0,
            duration: SLIDE_TIME,
            mode: Clutter.AnimationMode.EASE_IN_CUBIC,
            onComplete: () => {
                if (this._window !== window || this._isOpen)
                    return;
                this._window = null;
                this._send({cmd: 'hide'});
            },
        });
    }
}
