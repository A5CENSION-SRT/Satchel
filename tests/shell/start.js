// SPDX-License-Identifier: GPL-3.0-or-later
//
// Loads the test script once the Shell runs. The Shell would import it before it
// listens for the end of its own start, and wait forever if that takes too long.

import GLib from 'gi://GLib';

export async function run() {
    try {
        const script = await import(`file://${GLib.getenv('SATCHEL_TEST_SCRIPT')}`);
        await script.run();
    } catch (e) {
        printerr(`TEST FAIL ${e.message}\n${e.stack}`);
    }
}
