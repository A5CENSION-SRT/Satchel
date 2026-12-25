// SPDX-License-Identifier: GPL-3.0-or-later
//
// The shelf with the mouse: dragging in and out, and where it opens.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {check, report, runTest, sleep, waitFor} from './harness.js';
import {
    createExtensionDir, createSettings, createShelfScene, getMargins, screenshot,
} from './shelfUtils.js';

export function run() {
    return runTest(async () => {
        const extensionPath = createExtensionDir();
        const {ShelfController} = await import(`file://${extensionPath}/platform/shelfController.js`);
        const {
            home, uri, picture, source, target, input, moveTo, drag,
            tray, trayShown, count, readList,
        } = await createShelfScene();

        const settings = createSettings();
        const {values} = settings;
        // On the tray, but not on the icon in its middle.
        const besideHint = Main.layoutManager.primaryMonitor.width / 2 - 140;
        const drop = async number => {
            await drag(number);
            await moveTo(besideHint, 70);
            await waitFor(trayShown, 'the tray to open');
            await moveTo(besideHint, 90);
            await sleep(80);
            input.button(false);
        };
        const close = async () => {
            shelf.hide();
            await waitFor(() => !tray(), 'the tray to close');
        };
        const isCentred = index => {
            const monitor = Main.layoutManager.monitors[index];
            const frame = tray().meta_window.get_frame_rect();
            return Math.abs(frame.x + frame.width / 2 - monitor.x - monitor.width / 2) <= 1 &&
                frame.y === Main.layoutManager.getWorkAreaForMonitor(index).y;
        };

        const pasted = [];
        const onPaste = (uris, copyOnly) => pasted.push({uris, copyOnly});
        // Stands in for the store of Satchel.
        let notes = [];
        const setNotes = changed => {
            notes = changed;
            shelf.setNotes(notes);
        };
        const onNote = text => {
            const id = `note-${notes.length + 1}`;
            setNotes([...notes, {id, text}]);
            shelf.put({uris: [`satchel-note:${id}`]});
        };
        const callbacks = {onPaste, onNote};
        let shelf = new ShelfController({extensionPath, settings, ...callbacks});
        await sleep(200);
        check(!shelf._helper, 'no helper right at login');
        setNotes([]);

        // A drag that starts next to the bar and stays there.
        shelf._onDragEnter();
        shelf._onDragMotion(besideHint, 60);
        check(!shelf._isOpen, 'a drag that starts near the bar does not open the tray');

        // Drag near the bar and away again. The first visible frame must
        // already be in the right place.
        let firstX = null;
        const firstFrame = global.stage.connect('after-paint', () => {
            if (tray()?.opacity > 0)
                firstX ??= tray().x;
        });
        const started = GLib.get_monotonic_time();
        await drag(0);
        await moveTo(besideHint, 60);
        await waitFor(trayShown, 'the tray to open');
        report('time from drag start to open tray (ms)', (GLib.get_monotonic_time() - started) / 1000);
        const window = tray().meta_window;
        check(window.get_frame_rect().y === Main.panel.height && isCentred(0),
            'the tray is below the middle of the bar');
        await sleep(100);
        await screenshot('empty');
        global.stage.disconnect(firstFrame);
        report('first visible frame at', firstX, tray().x);
        check(firstX === tray().x, 'the tray does not flash elsewhere');
        check(window.window_type === Meta.WindowType.DOCK && window.skip_taskbar, 'the tray is a dock window');
        check(global.display.focus_window !== window, 'the tray has no focus');
        check(!global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null).includes(window), 'not in Alt+Tab');
        check(!Shell.AppSystem.get_default().get_running()
            .some(app => app.get_windows().includes(window)), 'not among running apps');
        await moveTo(besideHint, 600);
        await waitFor(() => !tray(), 'the tray to close');
        check(true, 'the empty tray closes when the drag moves away');
        await moveTo(30, 60);
        await waitFor(trayShown, 'the tray to open');
        for (let x = 30; x < Main.layoutManager.primaryMonitor.width / 2; x += 5) {
            input.move(x, 70);
            await sleep(16);
        }
        check(trayShown() && isCentred(0), 'it stays while the drag comes along the bar from the far end');
        check(!tray().meta_window.has_focus(), 'a drag does not focus the tray');
        await moveTo(besideHint, 600);
        await waitFor(() => !tray(), 'the tray to close');
        input.button(false);
        await sleep(300);

        // Drops.
        await drop(0);
        await waitFor(() => count() === 1, 'one item');
        check(true, 'a file can be dropped');
        await drop(0);
        await sleep(500);
        check(count() === 1, 'the same file is kept once');
        await drop(1);
        await waitFor(() => count() === 4, 'four items');
        check(true, 'a folder and more files can be dropped together');
        await drop(2);
        await waitFor(() => count() === 5, 'five items');
        await drop(3);
        await waitFor(() => count() === 6, 'six items');
        await sleep(400);
        report('saved', readList());
        check(readList()[5] === 'https://example.org/a?b=c%2Fd&e=f#part', 'a link is kept unchanged');
        const saved = GLib.file_get_contents(Gio.File.new_for_uri(readList()[4]).get_path())[1];
        const original = GLib.file_get_contents(picture)[1];
        check(new GLib.Bytes(saved).equal(new GLib.Bytes(original)), 'image data is saved unchanged');
        await screenshot('filled');
        await drop(4);
        await waitFor(() => count() === 7, 'the note');
        check(notes[0]?.text === 'just some words' && readList()[6] === 'satchel-note:note-1',
            'a dropped text becomes a quick note, and stays on the shelf');
        await sleep(500);
        await screenshot('note');
        setNotes([{id: 'note-1', text: 'edited in Satchel'}, {id: 'other', text: 'not on the shelf'}]);
        await sleep(300);
        check(count() === 7, 'other notes do not come by themselves');
        setNotes([]);
        await waitFor(() => count() === 6, 'the note to go');
        check(true, 'a note that is deleted in Satchel leaves the shelf');

        // The pointer is over the tray, so it stays; it closes after leaving.
        await sleep(700);
        check(trayShown(), 'the tray stays while the pointer is on it');
        const left0 = GLib.get_monotonic_time();
        await moveTo(300, 380);
        await waitFor(() => !tray(), 'the tray to close');
        report('time to close after leaving (ms)', (GLib.get_monotonic_time() - left0) / 1000);

        // The clock.
        const middle = Main.layoutManager.primaryMonitor.width / 2;
        await moveTo(middle + 30, 300);
        const near = GLib.get_monotonic_time();
        await moveTo(middle + 90, 12);
        await waitFor(trayShown, 'the tray to open near the clock');
        report('time to open near the clock (ms)', (GLib.get_monotonic_time() - near) / 1000);
        check(isCentred(0) && !tray().meta_window.has_focus(),
            'the pointer near the clock opens the tray, without focus');
        await sleep(600);
        check(trayShown(), 'it stays while the pointer is there');
        await moveTo(middle + 300, 12);
        await sleep(600);
        check(trayShown(), 'and moves along the bar above it');
        await moveTo(middle + 90, 90);
        await sleep(600);
        check(trayShown(), 'and while the pointer is on the tray');
        await moveTo(300, 380);
        await waitFor(() => !tray(), 'the tray to close');
        check(true, 'it closes after the pointer has left');

        // Against the edge of the screen, as for a dock, without the delay.
        values['shelf-open-delay'] = 1000;
        input.move(middle + 60, 40);
        await sleep(50);
        for (let i = 0; i < 12; i++) {
            input._pointer.notify_relative_motion(GLib.get_monotonic_time(), 0, -20);
            await sleep(10);
        }
        await sleep(350);
        check(trayShown(), 'a push against the edge opens it at once');
        values['shelf-open-delay'] = 150;
        await moveTo(300, 380);
        await waitFor(() => !tray(), 'the tray to close');
        const {dateMenu} = Main.panel.statusArea;
        await moveTo(middle, 12);
        await waitFor(trayShown, 'the tray to open again');
        input.button(true);
        await sleep(40);
        input.button(false);
        await waitFor(() => !tray(), 'the tray to make room');
        check(dateMenu.menu.isOpen, 'a click on the clock still opens the calendar');
        await moveTo(middle + 20, 12);
        await sleep(600);
        check(!tray(), 'the tray does not come over it');
        await moveTo(middle, 200);
        await moveTo(middle + 20, 12);
        input.button(true);
        await sleep(40);
        input.button(false);
        await sleep(300);
        check(!dateMenu.menu.isOpen, 'another click closes the calendar');
        await moveTo(middle + 30, 12);
        await sleep(600);
        check(!tray(), 'and the tray stays away until the pointer comes back');
        await moveTo(300, 12);
        await sleep(600);
        check(!tray(), 'the rest of the bar does not open it');
        values['shelf-on-hover'] = false;
        await moveTo(middle, 12);
        await sleep(600);
        check(!tray(), 'nor does the clock when that is switched off');
        values['shelf-on-hover'] = true;
        await moveTo(300, 380);

        // Several items with the mouse alone: the tray has no focus.
        await moveTo(middle, 12);
        await waitFor(trayShown, 'the tray');
        const click = async (x, y) => {
            await moveTo(x, y);
            await sleep(60);
            input.button(true);
            await sleep(40);
            input.button(false);
            await sleep(500);
        };

        // Drag out.
        const tile = column => {
            // Up to six tiles of 101 px with gaps of 4 px, in the middle of the tray.
            const {x, y, width} = tray().meta_window.get_frame_rect();
            const row = Math.min(count(), 6) * 105 - 4;
            return [x + (width - row) / 2 + 50 + column * 105, y + 85];
        };
        const tileAt = tile(3);
        const dropOnTarget = async (x, y) => {
            input.move(x, y);
            await sleep(60);
            input.button(true);
            await sleep(60);
            await moveTo(x + 5, y + 60);
            await moveTo(900, 540);
            await sleep(150);
            await screenshot('drag-out');
            input.button(false);
        };
        // At once, without a click or a rest before.
        input.move(...tile(3));
        await sleep(30);
        input.button(true);
        for (let i = 1; i <= 20; i++) {
            input.move(tileAt[0] + (900 - tileAt[0]) * i / 20, tileAt[1] + (540 - tileAt[1]) * i / 20);
            await sleep(16);
        }
        await sleep(150);
        input.button(false);
        await waitFor(() => target.title === 'target 1', 'the file on the target');
        check(true, 'the first press can drag an item out right away');
        await moveTo(middle, 12);
        await waitFor(trayShown, 'the tray');
        const holding = async (key, action) => {
            const notify = state => input._keyboard.notify_keyval(
                GLib.get_monotonic_time(), Clutter[`KEY_${key}`], state);
            notify(Clutter.KeyState.PRESSED);
            await sleep(60);
            await action();
            notify(Clutter.KeyState.RELEASED);
            await sleep(60);
        };
        // What Paste would take tells what is selected.
        const getSelected = async () => {
            pasted.length = 0;
            const {x, y, width} = tray().meta_window.get_frame_rect();
            await click(x + width - 210, y + 25);
            await waitFor(() => pasted.length === 1 && !tray(), 'the items to paste');
            await moveTo(middle, 200);
            await moveTo(middle, 12);
            await waitFor(trayShown, 'the tray');
            await moveTo(middle, 60);
            return pasted[0].uris.map(uri => readList().indexOf(uri)).join();
        };
        await click(...tile(1));
        await click(...tile(3));
        check(await getSelected() === '3', 'a click selects one item');
        await click(...tile(1));
        await holding('Shift_L', () => click(...tile(4)));
        await screenshot('range');
        check(await getSelected() === '1,2,3,4', 'Shift selects all in between');
        await click(...tile(4));
        await holding('Shift_L', () => click(...tile(2)));
        await holding('Control_L', () => click(...tile(3)));
        check(await getSelected() === '2,4', 'Ctrl takes one away again');
        // As with a touchpad, where the press is over before the Shell has said
        // which keys are held.
        const answer = shelf._sendModifiers.bind(shelf);
        shelf._sendModifiers = () => sleep(100).then(answer);
        const tap = async (x, y) => {
            await moveTo(x, y);
            input.button(true);
            input.button(false);
            await sleep(250);
        };
        await tap(...tile(1));
        await holding('Control_L', () => tap(...tile(3)));
        check(await getSelected() === '1,3', 'a tap follows the keys that are held');
        delete shelf._sendModifiers;
        await click(...tile(0));
        await holding('Control_L', () => click(...tile(2)));
        await screenshot('selected');
        pasted.length = 0;
        await dropOnTarget(...tile(2));
        await waitFor(() => target.title === 'target 2', 'two files on the target');
        check(true, 'the selected ones are dragged out together');
        const {x: left, y: top, width: wide} = tray().meta_window.get_frame_rect();
        const pasteAt = left + wide - 210;
        await click(pasteAt, top + 25);
        await waitFor(() => pasted.length === 1, 'the items to paste');
        check(pasted[0].uris.join() === [0, 2].map(i => readList()[i]).join() && !pasted[0].copyOnly,
            'Paste hands over the selected items');
        await waitFor(() => !tray(), 'the tray to close');
        check(!global.display.focus_window?.title.includes('Shelf'), 'the app has the focus again');
        await moveTo(300, 380);
        shelf.show();
        await waitFor(trayShown, 'the tray');
        await sleep(300);
        await dropOnTarget(...tile(0));
        await sleep(300);
        await waitFor(() => target.title === 'target 1', 'one file on the target');
        check(true, 'one file can be dragged out');
        await sleep(300);
        const frame = tray().meta_window.get_frame_rect();
        await dropOnTarget(frame.x + 84, frame.y + 25);
        await waitFor(() => target.title === 'target 6', 'all items on the target');
        check(true, 'everything can be dragged out at once');
        check(trayShown() && count() === 6, 'dragging out keeps the items');

        // Remove button of the first tile.
        const [tileX, tileY] = tile(0);
        await moveTo(tileX, tileY);
        await sleep(200);
        await screenshot('hover');
        await moveTo(tileX + 34, frame.y + 66);
        await sleep(200);
        input.button(true);
        await sleep(40);
        input.button(false);
        await waitFor(() => count() === 5, 'an item to be removed');
        check(GLib.file_test(`${home}/Quarterly report 2026 final.txt`, GLib.FileTest.EXISTS),
            'removing an item keeps the file');

        // Another controller, as after a restart, with one file gone.
        const process = shelf._helper.process;
        shelf.destroy();
        await waitFor(() => !tray() && !process.get_identifier(), 'the helper to stop');
        check(true, 'destroy() stops the helper');
        GLib.unlink(`${home}/beach.png`);
        shelf = new ShelfController({extensionPath, settings, ...callbacks});
        shelf.toggle();
        await waitFor(trayShown, 'the tray to open');
        await sleep(500);
        check(count() === 5, 'a missing file stays listed');
        await screenshot('missing');
        const all = tray().meta_window.get_frame_rect();
        await dropOnTarget(all.x + 84, all.y + 25);
        await waitFor(() => target.title === 'target 4', 'the files that exist');
        check(true, 'a missing file is left out of a drag');

        // Quick open and close.
        for (let i = 0; i < 7; i++) {
            shelf.toggle();
            await sleep(i * 15);
        }
        await waitFor(() => !tray(), 'the tray to close');
        shelf.toggle();
        await waitFor(trayShown, 'the tray to open again');
        check(true, 'quick toggling ends in the right state');

        // Clear.
        const clear = tray().meta_window.get_frame_rect();
        const pressKey = async name => {
            input.press(Clutter[`KEY_${name}`]);
            await sleep(300);
        };
        const before = count();
        const askToClear = () => click(clear.x + clear.width - 131, clear.y + 25);
        await askToClear();
        await screenshot('question');
        check(count() === before && tray().meta_window.has_focus(), 'Clear asks first');
        await pressKey('Escape');
        check(count() === before && trayShown(), 'Esc keeps everything');
        await askToClear();
        await pressKey('Left');
        await pressKey('Return');
        check(count() === before && trayShown(), 'the arrows go to Cancel');
        await askToClear();
        await pressKey('Return');
        await waitFor(() => count() === 0, 'the shelf to be empty');
        check(readList().length === 0 && GLib.file_test(`${home}/Holiday photos`, GLib.FileTest.IS_DIR),
            'Clear empties the shelf only');
        const dir = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/satchel/shelf`);
        check(!dir.enumerate_children('standard::name', 0, null).next_file(null), 'saved images are deleted');

        // A long list, with a damaged one before it.
        const restart = async contents => {
            shelf.destroy();
            await waitFor(() => !tray(), 'the tray to close');
            GLib.file_set_contents(`${GLib.get_user_data_dir()}/satchel/shelf.json`, contents);
            shelf = new ShelfController({extensionPath, settings, ...callbacks});
            shelf.toggle();
            await waitFor(trayShown, 'the tray');
            await sleep(300);
        };
        await restart('{"uris": [');
        check(count() === 0 && GLib.file_test(`${GLib.get_user_data_dir()}/satchel/shelf.json.broken`,
            GLib.FileTest.EXISTS), 'a damaged list is set aside');
        await restart(JSON.stringify({uris: Array.from({length: 14}, (_, i) => uri(`Notes ${i}.txt`))}));
        check(count() === 14 && tray().meta_window.get_frame_rect().height < 360, 'a long list scrolls');
        await screenshot('many');
        await restart('{"uris": []}');

        // Browsers offer links as a list of addresses.
        await drop(5);
        await waitFor(() => count() === 1, 'the link');
        check(readList()[0] === 'https://example.org/x%2Fy?q=%C3%BC#z', 'a link from a uri list is kept unchanged');

        // Above a maximized window, on every workspace.
        const above = () => {
            const order = global.display.sort_windows_by_stacking([tray().meta_window, source]);
            return order[1] === tray().meta_window;
        };
        shelf.hide();
        await waitFor(() => !tray(), 'the tray to close');
        source.maximize();
        source.activate(global.get_current_time());
        await sleep(400);
        shelf.show();
        await waitFor(trayShown, 'the tray');
        await sleep(100);
        await screenshot('maximized');
        check(above(), 'the tray opens above a maximized window');
        input.move(600, 600);
        await sleep(50);
        input.button(true);
        await sleep(50);
        input.button(false);
        await sleep(200);
        check(source.has_focus() && above(), 'a click on that window does not cover the tray');
        await drop(0);
        await waitFor(() => count() === 2, 'the dropped file');
        check(true, 'a drop works above a maximized window');
        const {workspace_manager: workspaces} = global;
        workspaces.append_new_workspace(true, global.get_current_time());
        await sleep(300);
        check(tray().visible && tray().meta_window.showing_on_its_workspace() &&
            tray().meta_window.located_on_workspace(workspaces.get_active_workspace()),
        'the tray stays when the workspace changes');
        await screenshot('workspace');
        workspaces.get_workspace_by_index(0).activate(global.get_current_time());
        source.unmaximize();
        await waitFor(() => {
            source.move_frame(true, 20, 420);
            return source.get_frame_rect().width === 600 && source.get_frame_rect().x === 20;
        }, 'the window to be restored');
        await sleep(300);
        await restart('{"uris": []}');
        shelf.hide();
        await waitFor(() => !tray(), 'the tray to close');

        // The tray on each monitor, and the drop hint in it.
        for (const [i, monitor] of Main.layoutManager.monitors.entries()) {
            input.move(monitor.x + 30, monitor.y + monitor.height - 30);
            await sleep(50);
            shelf.show();
            await waitFor(trayShown, 'the tray');
            check(isCentred(i), `the tray is centred on monitor ${i}`);

            await sleep(300);
            const {x, y, width} = tray().meta_window.get_frame_rect();
            const [left, right] = await getMargins(x + 70, y + 25, width - 140, 45);
            check(left > 0 && Math.abs(left - right) <= 2,
                `the hint is centred (${left} and ${right})`);
            await close();
        }

        // Growing out of the bar with animations on.
        shelf.hide();
        await waitFor(() => !tray(), 'the tray to close');
        new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}).set_boolean('enable-animations', true);
        await sleep(200);
        shelf.show();
        const positions = [];
        let last = 0;
        let longest = 0;
        await waitFor(() => tray(), 'the window');
        const paint = global.stage.connect('after-paint', () => {
            const now = GLib.get_monotonic_time();
            const actor = tray();
            if (actor?.opacity > 0 && actor.scale_y !== positions.at(-1)) {
                if (last)
                    longest = Math.max(longest, (now - last) / 1000);
                positions.push(actor.scale_y);
                last = now;
            }
        });
        await waitFor(trayShown, 'the tray to stop');
        global.stage.disconnect(paint);
        report('growth', positions.map(scale => scale.toFixed(2)), 'longest frame (ms)', longest);
        check(positions.length > 5, 'the tray grows out of the bar');

        // One item changes the height, over several frames.
        const heights = new Set();
        const measure = global.stage.connect('after-paint', () =>
            heights.add(tray().meta_window.get_frame_rect().height));
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, 'https://example.org/new');
        await sleep(200);
        input.press(Clutter.KEY_Control_L, Clutter.KEY_v);
        await waitFor(() => count() === 1, 'the link');
        await sleep(500);
        report('heights', [...heights]);
        check(heights.size > 4, 'it gets higher smoothly');
        const settled = heights.size;
        await sleep(400);
        check(heights.size === settled, 'and stays as it is then');
        global.stage.disconnect(measure);
        shelf.hide();
        await waitFor(() => !tray(), 'the tray to close');

        const access = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
        access.set_string('reduced-motion', 'reduce');
        shelf.show();
        const looks = [];
        await waitFor(() => {
            const {opacity, scale_y: scale} = tray() ?? {};
            if (opacity > 0)
                looks.push(scale);
            return trayShown();
        }, 'the tray');
        check(looks.every(scale => scale === 1), 'with less motion it only fades');
        shelf.hide();
        await waitFor(() => !tray(), 'the tray to close');
        access.reset('reduced-motion');

        // Glass for Blur my Shell, when the bar is see-through.
        const getGlass = () => tray().get_children()
            .find(child => child.style_class?.includes('bms-popup-blur-target'));
        shelf.show();
        await waitFor(trayShown, 'the tray');
        check(!getGlass(), 'there is no glass below a solid bar');
        await close();
        Main.panel.set_style('background-color: rgba(0, 0, 0, 0);');
        await sleep(200);
        shelf.show();
        await waitFor(trayShown, 'the tray');
        const glass = getGlass();
        const shape = tray().meta_window.get_frame_rect();
        check(glass?.get_transformed_position()[0] === shape.x + 40 &&
            glass.width === shape.width - 80 && glass.height === shape.height,
        'the glass has the shape of the tray');
        glass.add_style_class_name('bms-popup-blurred');
        check(shelf._isBlurred, 'and is tinted once it is blurred');
        await close();
        values['shelf-blur'] = false;
        shelf.show();
        await waitFor(trayShown, 'the tray');
        check(!getGlass() && !shelf._isBlurred, 'without the setting it is solid again');
        Main.panel.set_style(null);
        await close();

        // Not on drag when switched off.
        values['shelf-on-drag'] = false;
        await drag(0);
        await moveTo(besideHint, 60);
        await sleep(500);
        check(!tray(), 'the setting switches opening on drag off');
        input.button(false);
        values['shelf-on-drag'] = true;
        shelf.destroy();
    });
}
