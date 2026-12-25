// SPDX-License-Identifier: GPL-3.0-or-later
//
// Minimal helpers for the unit tests. Run a test with: gjs -m tests/unit/NAME.js

import GLib from 'gi://GLib';
import System from 'system';

export const sourceDir = GLib.filename_from_uri(
    GLib.uri_resolve_relative(import.meta.url, '../../src/extension', GLib.UriFlags.NONE))[0];

export function equal(actual, expected, name) {
    const [a, b] = [actual, expected].map(value => JSON.stringify(value));
    if (a !== b)
        throw new Error(`${name}: expected ${b}, got ${a}`);
}

export function ok(condition, name) {
    if (!condition)
        throw new Error(name);
}

// Runs every test, even after a failure, cleans up and exits with the result.
export async function run(tests, cleanUp = () => {}) {
    let failures = 0;
    for (const [name, test] of Object.entries(tests)) {
        try {
            await test();
            print(`ok ${name}`);
        } catch (e) {
            failures++;
            printerr(`FAIL ${name}: ${e.message}\n${e.stack}`);
        }
    }
    cleanUp();
    System.exit(failures ? 1 : 0);
}
