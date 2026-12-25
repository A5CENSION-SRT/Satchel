// SPDX-License-Identifier: GPL-3.0-or-later
//
// Rules that the whole source has to follow: see CONTRIBUTING.md and the review
// guidelines of extensions.gnome.org.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {equal, ok, run, sourceDir} from './testing.js';

const rootDir = GLib.canonicalize_filename('../..', sourceDir);
const TOOLKIT = ['Adw', 'Gdk', 'Gtk'];
const SHELL = ['Clutter', 'Meta', 'Shell', 'St'];
const SYSTEM_SETTINGS = ['enabled-extensions', 'hotkey', 'reduced-motion'];

function read(path) {
    return new TextDecoder().decode(GLib.file_get_contents(`${rootDir}/${path}`)[1]);
}

function listFiles(path) {
    const infos = [...Gio.File.new_for_path(`${rootDir}/${path}`)
        .enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NONE, null)];
    return infos.flatMap(info => {
        const child = `${path}/${info.get_name()}`;
        return info.get_file_type() === Gio.FileType.DIRECTORY ? listFiles(child) : [child];
    }).sort();
}

function getImports(text) {
    return [...text.matchAll(/^(?:import|export)\s(?:[^;]*?\sfrom\s)?'([^']+)';/gm)].map(match => match[1]);
}

const scripts = listFiles('src/extension').filter(path => path.endsWith('.js'))
    .map(path => ({path, text: read(path)}));
const isApp = ({path}) => path.includes('/shelf/') || path.endsWith('/prefs.js');
const inShell = scripts.filter(script => !isApp(script));
const inApps = scripts.filter(isApp);

function findUses(files, pattern) {
    return files.flatMap(({path, text}) => (text.match(pattern) ?? []).map(use => `${path}: ${use}`));
}

run({
    'every source file names its license'() {
        const files = ['src/extension', 'tests', 'tools'].flatMap(listFiles)
            .filter(path => /\.(js|css|py|sh)$/.test(path));
        ok(files.length > 50, 'the files are found');
        equal(files.filter(path => !read(path).slice(0, 200)
            .includes('SPDX-License-Identifier: GPL-3.0-or-later')), [], 'files without it');
    },

    'the Shell and GTK are kept apart'() {
        const uses = (files, names) => files.flatMap(({path, text}) => getImports(text)
            .filter(name => names.some(library => name.replace(/\?.*/, '') === `gi://${library}`))
            .map(name => `${path}: ${name}`));
        equal(uses(inShell, TOOLKIT), [], 'GTK in the Shell');
        equal(uses(inApps, SHELL), [], 'Shell libraries in an app');
    },

    'the logic in lib/ needs no Shell'() {
        const allowed = /^(gi:\/\/(Gio|GLib|GdkPixbuf)|\.\/\w+\.js)$/;
        const files = scripts.filter(({path}) => path.includes('/lib/'));
        equal(files.flatMap(({path, text}) => getImports(text)
            .filter(name => !allowed.test(name)).map(name => `${path}: ${name}`)), [], 'imports');
    },

    'every import exists'() {
        for (const {path, text} of scripts) {
            for (const name of getImports(text).filter(name => name.startsWith('.'))) {
                const target = GLib.canonicalize_filename(name, `${rootDir}/${GLib.path_get_dirname(path)}`);
                ok(GLib.file_test(target, GLib.FileTest.IS_REGULAR), `${path} imports ${name}`);
            }
        }
    },

    'nothing blocks the desktop'() {
        equal(findUses(inShell, /\b(\w+_sync|file_[gs]et_contents\w*|load_contents|replace_contents|query_exists)\(/g),
            [], 'calls that wait for the disk or a program');
    },

    'nothing is logged for debugging'() {
        equal(findUses(scripts, /\b(console\.(log|debug|info)|log|print|printerr)\(/g)
            .filter(use => !use.startsWith('src/extension/shelf/')), [], 'calls');
    },

    'every setting exists and is used'() {
        const schema = read('data/schemas/org.gnome.shell.extensions.satchel.gschema.xml.in');
        const keys = [...schema.matchAll(/<key name="([^"]+)"/g)].map(match => match[1]);
        const text = scripts.map(script => script.text).join('\n');
        equal(keys.filter(key => !text.includes(`'${key}'`) && !text.includes(`::${key}'`)), [], 'unused');
        const used = [...text.matchAll(/\b[sg]et_(?:boolean|int|string|strv|enum|value)\('([^']+)'/g),
            ...text.matchAll(/'changed::([^']+)'/g)].map(match => match[1]);
        ok(used.length > 20, 'the uses are found');
        equal([...new Set(used)].filter(key => !keys.concat(SYSTEM_SETTINGS).includes(key)),
            [], 'unknown');
        equal(keys.filter(key => !new RegExp(`<key name="${key}"[^>]*>[^]*?<summary>[^<]+</summary>`)
            .test(schema)), [], 'without a summary');
    },

    'the documents belong to this version'() {
        const version = read('meson.build').match(/^ {2}version: '(.+)',$/m)[1];
        ok(/^\d+\.\d+\.\d+$/.test(version), 'the version has three numbers');
        const headings = [...read('CHANGELOG.md').matchAll(/^## \[(.+?)\]/gm)].map(match => match[1]);
        ok(headings.includes(version), `the changelog has a part about ${version}`);
        const missing = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CHANGELOG.md'].flatMap(path =>
            [...read(path).matchAll(/\]\((?!https?:|#)([^)#]+)|src="([^"]+)"/g)]
                .map(match => match[1] ?? match[2])
                .filter(target => !GLib.file_test(`${rootDir}/${target}`, GLib.FileTest.EXISTS)));
        equal(missing, [], 'links to files that are gone');
    },
});
