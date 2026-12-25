// SPDX-License-Identifier: GPL-3.0-or-later

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';

import {Input, check, report, runTest, sleep, waitFor, waitForWindow} from './harness.js';
import {createExtensionDir, spawnShelfClient} from './shelfUtils.js';

const LINES = ['Meet at 14:30 in room B207.', 'Total: 1,249.50 EUR (paid)', 'https://example.org/a_b?c=1'];

export function run() {
    return runTest(async () => {
        const {ScreenText} = await import(`file://${createExtensionDir()}/platform/screenText.js`);
        const input = new Input();
        spawnShelfClient('text', LINES.join('\n'));
        const window = await waitForWindow('text');
        // With other tests running, its text can be drawn late.
        await sleep(2500);
        const {x, y, width, height} = window.get_frame_rect();

        const select = async (x1, y1, x2, y2) => {
            await sleep(200);
            input.move(x1, y1);
            await sleep(50);
            input.button(true);
            for (let i = 1; i <= 5; i++) {
                await sleep(20);
                input.move(x1 + (x2 - x1) * i / 5, y1 + (y2 - y1) * i / 5);
            }
            await sleep(50);
            input.button(false);
        };

        let language = 'eng';
        const reader = new ScreenText({getLanguage: () => language});

        // The longest time the Shell did not run its main loop.
        let last = GLib.get_monotonic_time();
        let gap = 0;
        const ticker = GLib.timeout_add(GLib.PRIORITY_HIGH, 2, () => {
            const now = GLib.get_monotonic_time();
            gap = Math.max(gap, now - last);
            last = now;
            return GLib.SOURCE_CONTINUE;
        });

        let capture = reader.capture();
        await select(x + 20, y + 60, x + width - 20, y + height - 20);
        const text = await capture;
        report('text', text);
        check(text === LINES.join('\n'), 'the text is read exactly');

        await sleep(300);
        gap = 0;
        capture = reader.capture();
        await select(2, 2, 1275, 715);
        check((await capture).includes(LINES[1]), 'text is found in a full screen area');
        report('longest main loop gap (ms)', gap / 1000);
        GLib.source_remove(ticker);

        await sleep(300);
        capture = reader.capture();
        await select(1000, 650, 1200, 700);
        check(await capture === '', 'an area without text gives an empty string');

        await sleep(300);
        capture = reader.capture();
        await sleep(200);
        input.press(Clutter.KEY_Escape);
        check(await capture === null, 'Escape cancels');

        await sleep(300);
        capture = reader.capture();
        await sleep(200);
        input.button(true);
        await sleep(50);
        input.button(false);
        check(await capture === null, 'a click cancels');

        await sleep(300);
        language = 'xxx';
        capture = reader.capture().catch(e => e);
        await select(x + 20, y + 60, x + width - 20, y + height - 20);
        const error = await capture;
        check(error instanceof Error && error.message.includes('xxx'), 'a missing language is an error');

        const path = GLib.getenv('PATH');
        GLib.setenv('PATH', '/nonexistent', true);
        check((await reader.capture().catch(e => e)) instanceof Error, 'missing Tesseract is an error');
        GLib.setenv('PATH', path, true);

        await sleep(300);
        capture = reader.capture();
        await sleep(200);
        reader.destroy();
        check(await capture === null, 'destroy() ends a pending selection');
        await waitFor(() => !global.stage.get_grab_actor(), 'the grab to end');

        // Stands in for Tesseract and never finishes.
        const bin = `${GLib.get_home_dir()}/bin`;
        const started = `${bin}/started`;
        GLib.mkdir(bin, 0o700);
        GLib.file_set_contents(`${bin}/tesseract`, `#!/bin/sh\necho $$ > "${started}"\nexec sleep 60\n`);
        GLib.chmod(`${bin}/tesseract`, 0o700);
        GLib.setenv('PATH', `${bin}:${path}`, true);
        const second = new ScreenText({getLanguage: () => 'eng'});
        capture = second.capture();
        await select(x + 20, y + 60, x + width - 20, y + height - 20);
        const readId = () => GLib.file_test(started, GLib.FileTest.EXISTS) &&
            new TextDecoder().decode(GLib.file_get_contents(started)[1]).trim();
        const id = await waitFor(readId, 'the recognition to start');
        second.destroy();
        check(await capture === null, 'destroy() ends a pending recognition');
        await waitFor(() => !GLib.file_test(`/proc/${id}`, GLib.FileTest.EXISTS), 'the program to stop');
        check(true, 'and stops the program');
    });
}
