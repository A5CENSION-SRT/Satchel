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
const SIDE_MARGIN = 8;
const SLIDE_TIME = 220;
const HIDE_DELAY = 900;
const HOVER_DELAY = 250;

function contains(rect, x, y, margin) {
    return x >= rect.x - margin && x < rect.x + rect.width + margin &&
        y >= rect.y - margin && y < rect.y + rect.height + margin;
}

// Runs the shelf window (shelf/shelf.js) and decides when and where it shows.
export class ShelfController {
    constructor({extensionPath, settings}) {
        this._script = GLib.build_filenamev([extensionPath, 'shelf', 'shelf.js']);
        this._settings = settings;
        this._cancellable = new Gio.Cancellable();

        this._helper = null;
        this._starts = 0;
        this._window = null;

        this._isOpen = false;
        this._place = null; // {monitor, x}: monitor index and centre of the tray
        // Reasons to keep the tray open. It hides shortly after the last one ends.
        this._holds = new Set();
        this._hideId = 0;
        this._hoverId = 0;
        this._dragArmed = false;

        this._createBadge();
        this._loadCount().catch(logError);

        global.backend.get_dnd().connectObject(
            'dnd-enter', () => this._onDragEnter(),
            'dnd-position-change', (_dnd, x, y) => this._onDragMotion(x, y),
            'dnd-leave', () => this._setHold('drag-near', false),
            this);
        global.display.connectObject('window-created',
            (_display, window) => this._onWindowCreated(window), this);
    }

    destroy() {
        this._cancellable.cancel();
        global.backend.get_dnd().disconnectObject(this);
        global.display.disconnectObject(this);
        this._isOpen = false;
        this._helper?.process.force_exit();
        this._helper = null;
        this._window?.disconnectObject(this);
        this._window = null;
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
        const monitor = this._monitorAt(x, y);
        this._open(monitor.index, monitor.x + monitor.width / 2);
        if (!this._helper)
            Main.notifyError(_('Satchel'), _('The shelf could not be opened'));
    }

    hide() {
        this._holds.clear();
        this._clearTimeouts();
        if (!this._isOpen)
            return;
        this._isOpen = false;
        if (this._window)
            this._slideOut();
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
            this._openUnderBadge();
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
                this._openUnderBadge();
            });
        }
    }

    _openUnderBadge() {
        const [x] = this._badge.get_transformed_position();
        this._open(Main.layoutManager.primaryIndex, x + this._badge.width / 2);
    }

    _onDragEnter() {
        this._dragArmed = false;
        // Started now, so that the window is ready when the drag reaches the bar.
        if (this._settings.get_boolean('shelf-on-drag'))
            this._ensureHelper();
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

        const trigger = near && this._dragArmed && !monitor.inFullscreen &&
            this._settings.get_boolean('shelf-on-drag');
        this._setHold('drag-near', trigger);
        if (trigger && !this._isOpen)
            this._open(monitor.index, x);
    }

    _monitorAt(x, y) {
        const {monitors, primaryMonitor} = Main.layoutManager;
        return monitors.find(monitor => contains(monitor, x, y, 0)) ?? primaryMonitor;
    }

    _setHold(reason, active) {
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
        for (const id of ['_hideId', '_hoverId']) {
            if (this[id])
                GLib.source_remove(this[id]);
            this[id] = 0;
        }
    }

    _open(monitor, x) {
        this._ensureHelper();
        if (!this._helper || this._isOpen)
            return;
        this._isOpen = true;
        this._place = {monitor, x};
        if (this._window)
            this._slideIn();
        else
            this._send('show');
    }

    _ensureHelper() {
        // One restart after a crash; a helper that crashes twice stays off.
        if (this._helper || this._starts === 2)
            return;
        this._starts++;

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
            this._helper = {client, process, written: Promise.resolve()};
            this._readEvents(this._helper,
                new Gio.DataInputStream({base_stream: process.get_stdout_pipe()}));
        } catch (e) {
            logError(e, 'Satchel: the shelf could not be started');
        }
    }

    _readEvents(helper, stdout) {
        stdout.read_line_async(GLib.PRIORITY_DEFAULT, this._cancellable, (_stdout, result) => {
            // destroy() may have run while a finished read was waiting.
            if (this._helper !== helper)
                return;
            const [line] = stdout.read_line_finish_utf8(result);
            if (line === null) {
                // The helper has stopped by itself.
                this._helper = null;
                this._window = null;
                this.hide();
                return;
            }
            this._onEvent(JSON.parse(line));
            this._readEvents(helper, stdout);
        });
    }

    _onEvent({event, count, active}) {
        switch (event) {
        case 'count':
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
        case 'close':
            this.hide();
            break;
        }
    }

    // Writes one after the other, since a stream allows one pending write.
    _send(cmd) {
        const helper = this._helper;
        const bytes = new TextEncoder().encode(`${JSON.stringify({cmd})}\n`);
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

        // Dock windows stay out of the overview and Alt+Tab, and take no focus.
        window.set_type(Meta.WindowType.DOCK);
        this._window = window;
        window.connectObject('unmanaged', () => {
            if (this._window === window)
                this._window = null;
        }, this);
        const actor = window.get_compositor_private();
        actor.opacity = 0;
        const id = actor.connect('first-frame', () => {
            actor.disconnect(id);
            if (this._window !== window)
                return;
            actor.translation_y = -window.get_frame_rect().height;
            if (this._isOpen)
                this._slideIn();
            else
                this._slideOut();
        });
    }

    _slideIn() {
        const {width} = this._window.get_frame_rect();
        const area = Main.layoutManager.getWorkAreaForMonitor(this._place.monitor);
        const left = area.x + SIDE_MARGIN;
        const right = area.x + area.width - width - SIDE_MARGIN;
        const x = Math.clamp(Math.round(this._place.x - width / 2), left, right);
        this._window.move_frame(false, x, area.y);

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
                this._send('hide');
            },
        });
    }
}
