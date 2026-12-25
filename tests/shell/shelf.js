// SPDX-License-Identifier: GPL-3.0-or-later

import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Input, check, report, runTest, sleep, waitFor, waitForWindow} from './harness.js';
import {createExtensionDir, screenshot, spawnShelfClient} from './shelfUtils.js';

export function run() {
    return runTest(async () => {
        const extensionPath = createExtensionDir();
        const {ShelfController} = await import(`file://${extensionPath}/platform/shelfController.js`);

        const home = GLib.get_home_dir();
        const uri = name => Gio.File.new_for_path(`${home}/${name}`).get_uri();
        GLib.mkdir(`${home}/Holiday photos`, 0o700);
        GLib.file_set_contents(`${home}/Quarterly report 2026 final.txt`, 'report');
        GLib.file_set_contents(`${home}/übung #1 50%.txt`, 'names');
        const picture = `${home}/original.png`;
        const pixbuf = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 600, 400);
        pixbuf.fill(0x4a90d9ff);
        pixbuf.savev(picture, 'png', [], []);
        Gio.File.new_for_path(picture).copy(
            Gio.File.new_for_path(`${home}/beach.png`), 0, null, null);

        let onDrag = true;
        const settings = {get_boolean: () => onDrag};
        const input = new Input();
        const sources = [
            uri('Quarterly report 2026 final.txt'),
            [uri('Holiday photos'), uri('übung #1 50%.txt'), uri('beach.png')].join(','),
            `image:${picture}`,
            'text:https://example.org/a?b=c%2Fd&e=f#part',
            'text:just some words',
            'uri-list:https://example.org/x%2Fy?q=%C3%BC#z',
        ];
        spawnShelfClient('source', ...sources);
        const source = await waitForWindow('source');
        spawnShelfClient('target');
        const target = await waitForWindow('target');
        for (const [window, x] of [[source, 20], [target, 660]]) {
            await waitFor(() => {
                window.move_frame(true, x, 420);
                return window.get_frame_rect().width === 600 && window.get_frame_rect().x === x;
            }, 'the test window to be in place');
        }
        await sleep(500);

        const moveTo = async (x, y) => {
            const [fromX, fromY] = global.get_pointer();
            for (let i = 1; i <= 10; i++) {
                input.move(fromX + (x - fromX) * i / 10, fromY + (y - fromY) * i / 10);
                await sleep(16);
            }
        };
        const drag = async index => {
            const rect = source.get_frame_rect();
            input.move(rect.x + rect.width * (index + 0.5) / sources.length, rect.y + rect.height / 2);
            await sleep(60);
            input.button(true);
            await sleep(60);
            const [x, y] = global.get_pointer();
            await moveTo(x + 30, y - 40);
        };
        const tray = () => global.get_window_actors()
            .find(actor => actor.meta_window.title === 'Satchel Shelf');
        const trayShown = () => {
            const actor = tray();
            return actor?.opacity === 255 && actor.translation_y === 0 && actor;
        };
        const badge = () => Object.entries(Main.panel.statusArea)
            .find(([name]) => name.includes('shelf'))?.[1];
        const count = () => badge().visible ? Number(shelf._badgeLabel.text) : 0;
        const drop = async index => {
            await drag(index);
            await moveTo(500, 70);
            await waitFor(trayShown, 'the tray to open');
            await moveTo(500, 90);
            await sleep(80);
            input.button(false);
        };

        let shelf = new ShelfController({extensionPath, settings});
        await sleep(200);
        check(!shelf._helper && !badge().visible, 'no helper and no badge before first use');

        // A drag that starts next to the bar and stays there.
        shelf._onDragEnter();
        shelf._onDragMotion(500, 60);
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
        await moveTo(500, 60);
        await waitFor(trayShown, 'the tray to open');
        report('time from drag start to open tray (ms)', (GLib.get_monotonic_time() - started) / 1000);
        const window = tray().meta_window;
        const rect = window.get_frame_rect();
        report('tray', [rect.x, rect.y, rect.width, rect.height]);
        check(rect.y === Main.panel.height && Math.abs(rect.x + rect.width / 2 - 500) < 20,
            'the tray is below the bar, near the pointer');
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
        await moveTo(500, 600);
        await waitFor(() => !tray(), 'the tray to close');
        input.button(false);
        check(true, 'the empty tray closes when the drag moves away');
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
        const index = () => JSON.parse(new TextDecoder().decode(
            GLib.file_get_contents(`${GLib.get_user_data_dir()}/satchel/shelf.json`)[1])).uris;
        report('saved', index());
        check(index()[5] === 'https://example.org/a?b=c%2Fd&e=f#part', 'a link is kept unchanged');
        const saved = GLib.file_get_contents(Gio.File.new_for_uri(index()[4]).get_path())[1];
        const original = GLib.file_get_contents(picture)[1];
        check(new GLib.Bytes(saved).equal(new GLib.Bytes(original)), 'image data is saved unchanged');
        await screenshot('filled');
        await drop(4);
        await sleep(600);
        check(count() === 6, 'plain words are not accepted');
        await screenshot('rejected');

        // The pointer is over the tray, so it stays; it closes after leaving.
        await sleep(1500);
        check(trayShown(), 'the tray stays while the pointer is on it');
        await moveTo(300, 380);
        await waitFor(() => !tray(), 'the tray to close');
        check(badge().visible, 'the badge stays');
        await screenshot('badge');

        // Badge: hover, click, click.
        const focus = global.display.focus_window;
        const [badgeX, badgeY] = badge().get_transformed_position();
        await moveTo(badgeX + badge().width / 2, badgeY + 10);
        await waitFor(trayShown, 'the tray to open on hover');
        check(true, 'hovering the badge opens the tray');
        input.button(true);
        await sleep(40);
        input.button(false);
        await sleep(100);
        await moveTo(300, 380);
        await sleep(1500);
        check(trayShown(), 'a click keeps the tray open');

        // Drag out.
        const tile = column => {
            const {x, y} = tray().meta_window.get_frame_rect();
            return [x + 12 + 52 + column * 104, y + 100];
        };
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
        await dropOnTarget(...tile(0));
        await waitFor(() => target.title === 'target 1', 'one file on the target');
        check(true, 'one file can be dragged out');
        await sleep(300);
        const frame = tray().meta_window.get_frame_rect();
        await dropOnTarget(frame.x + 40, frame.y + 28);
        await waitFor(() => target.title === 'target 6', 'all items on the target');
        check(true, 'everything can be dragged out at once');
        check(trayShown() && count() === 6, 'dragging out keeps the items');
        check(global.display.focus_window === focus || global.display.focus_window === target,
            'using the tray does not focus it');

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
        check(global.display.focus_window !== tray().meta_window, 'a click does not focus the tray');

        // Another controller, as after a restart, with one file gone.
        const process = shelf._helper.process;
        shelf.destroy();
        await waitFor(() => !tray() && !process.get_identifier(), 'the helper to stop');
        check(!badge(), 'destroy() removes the badge and stops the helper');
        GLib.unlink(`${home}/beach.png`);
        shelf = new ShelfController({extensionPath, settings});
        await waitFor(() => count() === 5, 'the saved count');
        check(!shelf._helper, 'the count is restored without the helper');
        shelf.toggle();
        await waitFor(trayShown, 'the tray to open');
        await sleep(500);
        check(count() === 5, 'a missing file stays listed');
        await screenshot('missing');
        const all = tray().meta_window.get_frame_rect();
        await dropOnTarget(all.x + 40, all.y + 28);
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
        input.move(clear.x + clear.width - 75, clear.y + 28);
        await sleep(100);
        input.button(true);
        await sleep(40);
        input.button(false);
        await waitFor(() => count() === 0, 'the shelf to be empty');
        check(index().length === 0 && GLib.file_test(`${home}/Holiday photos`, GLib.FileTest.IS_DIR),
            'Clear empties the shelf only');
        const dir = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/satchel/shelf`);
        check(!dir.enumerate_children('standard::name', 0, null).next_file(null), 'saved images are deleted');

        // A long list, with a damaged one before it.
        const restart = async contents => {
            shelf.destroy();
            await waitFor(() => !tray(), 'the tray to close');
            GLib.file_set_contents(`${GLib.get_user_data_dir()}/satchel/shelf.json`, contents);
            shelf = new ShelfController({extensionPath, settings});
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
        check(index()[0] === 'https://example.org/x%2Fy?q=%C3%BC#z', 'a link from a uri list is kept unchanged');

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

        // Slide with animations on.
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
            if (actor?.opacity > 0 && actor.translation_y !== positions.at(-1)) {
                if (last)
                    longest = Math.max(longest, (now - last) / 1000);
                positions.push(actor.translation_y);
                last = now;
            }
        });
        await waitFor(trayShown, 'the slide to end');
        global.stage.disconnect(paint);
        report('slide', positions.map(Math.round), 'longest frame (ms)', longest);
        check(positions.length > 5, 'the tray slides');
        shelf.hide();
        await waitFor(() => !tray(), 'the tray to close');

        // Not on drag when switched off.
        onDrag = false;
        await drag(0);
        await moveTo(500, 60);
        await sleep(500);
        check(!tray(), 'the setting switches opening on drag off');
        input.button(false);
        onDrag = true;

        // A crash allows one restart.
        shelf._helper.process.force_exit();
        await waitFor(() => !shelf._helper, 'the crash to be noticed');
        shelf.toggle();
        await waitFor(trayShown, 'the tray after a crash');
        check(true, 'the helper restarts once');
        shelf._helper.process.force_exit();
        await waitFor(() => !shelf._helper && !tray(), 'the second crash to be noticed');
        shelf.toggle();
        await sleep(300);
        check(!shelf._helper, 'but not twice');
        shelf.destroy();

        // destroy() at bad moments.
        for (const delay of [0, 30, 250, 500]) {
            shelf = new ShelfController({extensionPath, settings});
            shelf.toggle();
            await sleep(delay);
            const {process: helper} = shelf._helper;
            shelf.destroy();
            await waitFor(() => !helper.get_identifier() && !tray(), 'the helper to stop');
        }
        shelf = new ShelfController({extensionPath, settings});
        await drag(0);
        await moveTo(500, 60);
        shelf.destroy();
        await moveTo(500, 80);
        input.button(false);
        await sleep(300);
        check(!tray(), 'destroy() while starting and while dragging');
    });
}
