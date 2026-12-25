// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {Store, detectKind} from '../../src/extension/lib/store.js';
import {equal, ok, run} from './testing.js';

const root = GLib.Dir.make_tmp('satchel-store-XXXXXX');
let count = 0;

const newDir = () => `${root}/${count++}`;
const bytes = text => new GLib.Bytes(new TextEncoder().encode(text));
const plain = text => ({text, formats: [{mime: 'text/plain', bytes: bytes(text)}]});
const html = (text, markup) => ({text, formats: [
    {mime: 'text/plain;charset=utf-8', bytes: bytes(text)},
    {mime: 'text/html', bytes: bytes(markup)},
]});
const image = content => ({text: '', formats: [{mime: 'image/png', bytes: bytes(content)}]});
const texts = store => store.clips.map(clip => clip.text);
const decode = data => new TextDecoder().decode(data.toArray());
const write = (path, content) => GLib.file_set_contents(path, content);
const readIndex = dir => JSON.parse(new TextDecoder().decode(
    GLib.file_get_contents(`${dir}/clips.json`)[1]));

function blobs(dir) {
    const names = [];
    const entries = GLib.Dir.open(`${dir}/blobs`, 0);
    for (let name = entries.read_name(); name; name = entries.read_name())
        names.push(name);
    return names.sort();
}

function mode(path) {
    return (Gio.File.new_for_path(path)
        .query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null)
        .get_attribute_uint32('unix::mode') & 0o777).toString(8);
}

async function open(dir = newDir(), options = {}) {
    const store = new Store({dir, ...options});
    await store.load();
    return store;
}

async function fails(promise, name) {
    let failed = false;
    await promise.catch(() => {
        failed = true;
    });
    ok(failed, name);
}

await run({
    'detects kinds'() {
        const cases = [
            ['hello', [], 'text'],
            ['https://a.org/?q=1', [], 'link'],
            ['see https://a.org', [], 'text'],
            ['#ff8800', [], 'color'],
            ['/tmp/a\n/tmp/b', ['text/uri-list'], 'files'],
            ['https://a.org', ['text/uri-list'], 'link'],
            ['', ['image/png'], 'image'],
            ['cells', ['image/png'], 'text'],
        ];
        for (const [text, mimes, kind] of cases)
            equal(detectKind(text, mimes), kind, text);
    },

    async 'keeps everything across a restart, privately'() {
        const store = await open();
        const dir = store._dir.get_path();
        await store.add(html('rich', '<b>rich</b>'));
        const picture = await store.add(image('PNG'));
        const quill = await store.addQuill('home', '12 Main Street');
        await store.flush();

        const again = await open(dir);
        equal(again.clips, store.clips, 'clips');
        equal(again.clips[0].id, quill.id, 'pinned first');
        const formats = await again.readFormats(again.clips[2].id);
        equal(formats.map(({mime, bytes: b}) => [mime, decode(b)]),
            [['text/plain;charset=utf-8', 'rich'], ['text/html', '<b>rich</b>']], 'formats');
        equal(decode((await again.readFormats(picture.id))[0].bytes), 'PNG', 'image');
        ok(GLib.file_test(again.blobPath(picture.id, 'image/'), GLib.FileTest.EXISTS), 'path');
        equal(again.blobPath(quill.id, 'image/'), null, 'no path');

        equal([mode(dir), mode(`${dir}/blobs`), mode(`${dir}/clips.json`),
            mode(again.blobPath(picture.id, 'image/'))], ['700', '700', '600', '600'], 'modes');
    },

    async 'merges equal content'() {
        const store = await open();
        await store.add(html('a', '<b>a</b>'));
        await store.add(plain('b'));
        // Not awaited one by one, as when two copies follow each other quickly.
        const [first, second] = await Promise.all([store.add(plain('a')), store.add(plain('a'))]);
        equal(first.id, second.id, 'same clip');
        equal(texts(store), ['a', 'b'], 'moved to the top');
        equal(first.formats, [], 'the latest formats win');
        await store.add(image('1'));
        await store.add(image('1'));
        equal(store.clips.length, 3, 'images');

        store.setTag(first.id, 'letter');
        await store.add(html('a', '<i>a</i>'));
        equal([first.pinned, first.tag, first.formats.length], [true, 'letter', 0], 'pin and tag');
        await store.flush();
        equal(blobs(store._dir.get_path()).length, 1, 'only the image is left on disk');
    },

    async 'turns copied files into paths'() {
        const store = await open();
        const list = 'copy\nfile:///tmp/a%20b\nsftp://host/c';
        const clip = await store.add({text: 'x', formats: [
            {mime: 'x-special/gnome-copied-files', bytes: bytes(list)}]});
        equal([clip.kind, clip.text], ['files', '/tmp/a b\nsftp://host/c'], 'files');
        const link = await store.add({text: 'https://a.org', formats: [
            {mime: 'text/uri-list', bytes: bytes('https://a.org\r\n')}]});
        equal(link.kind, 'link', 'web link');
        equal(await store.add({text: '', formats: []}), null, 'nothing');
    },

    async 'orders, pins and moves'() {
        const store = await open();
        for (const text of ['c', 'b', 'a'])
            await store.add(plain(text));
        const id = text => store.clips.find(clip => clip.text === text).id;
        store.setPinned(id('b'), true);
        store.setTag(id('c'), 'see');
        equal(texts(store), ['b', 'c', 'a'], 'pinned in order');
        store.move(id('b'), 5);
        equal(texts(store), ['c', 'b', 'a'], 'stays in its group');
        store.move(id('a'), -1);
        equal(texts(store), ['c', 'b', 'a'], 'only one');
        store.setPinned(id('c'), false);
        equal([texts(store), store.get(id('c')).tag], [['b', 'c', 'a'], ''], 'unpinned');
        store.touch(id('a'));
        equal(texts(store), ['b', 'a', 'c'], 'touched');
        store.clearUnpinned();
        equal(texts(store), ['b'], 'cleared');
        store.remove('missing');
    },

    async 'limits only unpinned clips'() {
        const store = await open(undefined, {historyLimit: 2});
        const pinned = await store.add(html('p', '<p>'));
        store.setPinned(pinned.id, true);
        for (const text of ['1', '2', '3'])
            await store.add(html(text, text));
        equal(texts(store), ['p', '3', '2'], 'limit');
        store.setHistoryLimit(1);
        equal(texts(store), ['p', '3'], 'lower limit');
        await store.flush();
        equal(blobs(store._dir.get_path()).length, 2, 'blobs');
    },

    async 'edits text'() {
        const store = await open();
        await store.add(plain('new'));
        const clip = await store.add(html('old', '<b>old</b>'));
        store.setText(clip.id, '#fff');
        equal([clip.kind, clip.formats], ['color', []], 'kind and formats');
        store.setText(clip.id, 'new');
        equal(texts(store), ['new'], 'merged with an equal clip');
        store.setText(clip.id, '');
        equal(clip.text, 'new', 'never empty');
    },

    async 'gives one value several names'() {
        const store = await open();
        await store.add(plain('x'));
        const one = await store.addQuill('one', 'x');
        const two = await store.addQuill('two', 'x');
        const again = await store.addQuill('two', 'x');
        equal([store.clips.length, one.id === two.id, two.id === again.id],
            [2, false, true], 'clips');
    },

    async 'reports changes'() {
        const store = await open();
        let calls = 0;
        const handler = store.connect(() => calls++);
        await store.add(plain('a'));
        ok(calls > 0, 'called');
        store.disconnect(handler);
        calls = 0;
        await store.add(plain('b'));
        equal(calls, 0, 'disconnected');
    },

    async 'saves by itself'() {
        const store = await open();
        await store.add(plain('a'));
        await new Promise(resolve => GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 800, resolve));
        equal(readIndex(store._dir.get_path()).length, 1, 'saved');
    },

    async 'keeps the last changes when restarted at once'() {
        const store = await open();
        const dir = store._dir.get_path();
        const adding = store.add(html('late', '<b>'));
        store.destroy();
        const again = await open(dir);
        await adding;
        equal(texts(again), ['late'], 'clip');
        equal(blobs(dir).length, 1, 'blob');
    },

    async 'never overwrites clips that were not loaded'() {
        const first = await open();
        const dir = first._dir.get_path();
        await first.add(plain('precious'));
        await first.flush();

        const unloaded = new Store({dir});
        await fails(unloaded.add(plain('x')), 'add is refused');
        unloaded.clearUnpinned();
        unloaded.destroy();
        const loading = new Store({dir});
        const load = loading.load();
        loading.destroy();
        await load;
        equal(texts(await open(dir)), ['precious'], 'kept');
    },

    async 'sets a corrupt index aside'() {
        const dir = newDir();
        GLib.mkdir_with_parents(`${dir}/blobs`, 0o700);
        write(`${dir}/blobs/some-blob`, 'data');
        for (const content of ['{"half', '{"not": "a list"}']) {
            write(`${dir}/clips.json`, content);
            equal((await open(dir)).clips, [], 'empty');
        }
        ok(GLib.file_test(`${dir}/clips.json.broken`, GLib.FileTest.EXISTS), 'first');
        ok(GLib.file_test(`${dir}/clips.json.broken.1`, GLib.FileTest.EXISTS), 'second');
        equal(blobs(dir), ['some-blob'], 'blobs stay');
    },

    async 'skips bad entries and orphan blobs'() {
        const dir = newDir();
        GLib.mkdir_with_parents(`${dir}/blobs`, 0o700);
        write(`${dir}/outside`, 'untouched');
        write(`${dir}/blobs/used`, 'x');
        write(`${dir}/blobs/orphan`, 'x');
        const good = {id: '1', kind: 'text', text: 'good', hash: 'h', formats: [
            {mime: 'text/html', blob: 'used', size: 1},
            {mime: 'text/rtf', blob: 'missing', size: 1},
            {mime: 'text/x', blob: '../outside', size: 1},
            null,
        ]};
        write(`${dir}/clips.json`, JSON.stringify([
            null, 7, 'text', {}, {...good, id: 2}, {...good, id: '3', kind: 'odd'},
            {...good, id: '4', formats: null}, {...good, id: '5', kind: 'image', text: '', formats: []},
            good, good,
        ]));
        const store = await open(dir);
        equal(texts(store), ['good'], 'one entry');
        equal(store.clips[0].formats.map(({blob}) => blob), ['used'], 'formats');
        equal(blobs(dir), ['used'], 'orphans');
        store.remove('1');
        await store.flush();
        equal([blobs(dir), GLib.file_test(`${dir}/outside`, GLib.FileTest.EXISTS)],
            [[], true], 'after removal');
    },
}, () => GLib.spawn_command_line_sync(`rm -rf ${root}`));
