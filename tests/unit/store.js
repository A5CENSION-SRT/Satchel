// SPDX-License-Identifier: GPL-3.0-or-later

import GdkPixbuf from 'gi://GdkPixbuf';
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
const sleep = ms => new Promise(resolve => {
    GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, ms, resolve);
});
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
            ['me.too+x@mail.example.org', [], 'email'],
            [' ünal@bücher.example ', [], 'email'],
            ['mailto:me@example.org?subject=Hi', [], 'email'],
            ['write to me@example.org', [], 'text'],
            ['me@localhost', [], 'text'],
            ['git@github.com:me/repo.git', [], 'text'],
            ['+91 98765 43210', [], 'phone'],
            ['tel:+919876543210', [], 'phone'],
            ['2026-12-25', [], 'text'],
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

    async 'gives every Quill entry a name of its own'() {
        const store = await open();
        const home = await store.addQuill(' Café ', 'old');
        await store.addQuill('work', '1 Office Road');
        await store.add(plain('new'));
        equal(home.tag, 'Café', 'spaces around the name are dropped');
        for (const name of ['Café', ' cafe', 'CAFÉ '])
            equal(store.quillNamed(name)?.id, home.id, name);
        equal([store.quillNamed('caf'), store.quillNamed(' ')], [null, null], 'other names');

        const again = await store.addQuill('cafe', 'new');
        equal([again.id, store.clips.map(({tag, text}) => [tag, text])],
            [home.id, [['cafe', 'new'], ['work', '1 Office Road']]], 'the entry gets the new text');

        const picture = await store.add(image('PNG'));
        store.setTag(picture.id, 'face');
        await fails(store.addQuill('Face', 'text'), 'a picture is not replaced');
        equal([store.get(picture.id).tag, store.clips.length], ['face', 3], 'nor changed');

        store.remove(home.id);
        await store.addQuill('Cafe', 'newer');
        equal(store.undo(), [home.id], 'the old entry comes back');
        equal([home.tag, home.pinned, store.quillNamed('cafe').text], ['', true, 'newer'],
            'without the name, which is taken now');
    },

    async 'keeps entries that already share a name'() {
        const dir = newDir();
        GLib.mkdir_with_parents(dir, 0o700);
        write(`${dir}/clips.json`, JSON.stringify(['a', 'b'].map(text => (
            {id: text, kind: 'text', text, formats: [], hash: text, pinned: true, tag: 'same'}))));
        const store = await open(dir);
        equal(store.clips.map(({tag, text}) => [tag, text]), [['same', 'a'], ['same', 'b']], 'both');
    },

    async 'keeps the app and the size of images'() {
        const [, png] = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 30, 20)
            .save_to_bufferv('png', [], []);
        const store = await open();
        const picture = await store.add(
            {text: '', formats: [{mime: 'image/png', bytes: new GLib.Bytes(png)}], app: 'Paint'});
        equal([picture.width, picture.height, picture.app], [30, 20, 'Paint'], 'picture');
        const broken = await store.add(image('not a picture'));
        equal([broken.width, broken.height, broken.app], [0, 0, ''], 'unknown size');
        const text = await store.add({...plain('a'), app: 'Editor'});
        await store.add({...plain('a'), app: 'Browser'});
        equal([text.width, text.app], [0, 'Browser'], 'text');
        await store.flush();
        equal((await open(store._dir.get_path())).clips, store.clips, 'after a restart');
    },

    async 'loads an index from before notes, apps and phone numbers'() {
        const dir = newDir();
        GLib.mkdir_with_parents(`${dir}/blobs`, 0o700);
        write(`${dir}/clips.json`, JSON.stringify([
            {id: '1', kind: 'text', text: '+91 98765 43210', formats: [], hash: 'old',
                pinned: true, tag: 'phone', created: 5, used: 6},
            {id: '2', kind: 'text', text: 'plain', formats: [], hash: 'kept',
                pinned: false, tag: '', created: 7, used: 8},
        ]));
        const store = await open(dir);
        const [phone, text] = store.clips;
        equal([phone.kind, phone.tag, phone.note, phone.app, phone.width, phone.used],
            ['phone', 'phone', false, '', 0, 6], 'phone number');
        equal([text.kind, text.hash], ['text', 'kept'], 'text');
        await store.add(plain('+91 98765 43210'));
        equal(store.clips.length, 2, 'copying the number again finds the entry');
    },

    async 'keeps notes'() {
        const store = await open(undefined, {historyLimit: 1});
        const note = await store.addNote('buy milk');
        equal([note.note, note.pinned, note.tag], [true, true, ''], 'note');
        const copied = await store.add(plain('from a copy'));
        equal((await store.addNote('from a copy')).id, copied.id, 'an equal clip becomes a note');
        for (const text of ['1', '2'])
            await store.add(plain(text));
        store.clips.forEach(clip => {
            clip.used = 0;
        });
        store.setAutoClearDays(1);
        store.clearUnpinned();
        equal(texts(store), ['buy milk', 'from a copy'], 'only notes are left');
        await store.flush();
        equal((await open(store._dir.get_path())).clips, store.clips, 'after a restart');
        store.setPinned(note.id, false);
        equal(note.note, false, 'not a note when unpinned');
    },

    async 'undoes a removal'() {
        const store = await open();
        for (const text of ['c', 'b', 'a'])
            await store.add(html(text, `<b>${text}</b>`));
        const picture = await store.add(image('PNG'));
        const quill = await store.addQuill('home', '12 Main Street');
        await store.addQuill('work', '1 Office Road');
        const before = JSON.stringify(store.clips);
        equal([store.canUndo, store.undo()], [false, []], 'nothing to undo');
        store.remove('missing');
        equal(store.canUndo, false, 'nothing was removed');

        store.remove(quill.id);
        store.remove(picture.id);
        store.remove(store.clips.at(-2).id);
        equal(texts(store), ['1 Office Road', 'a', 'c'], 'removed');
        await store.flush();
        equal(readIndex(store._dir.get_path()).length, 3, 'removed from the index');
        equal([store.undo(), store.undo(), store.undo()].flat().length, 3, 'three steps');
        equal(JSON.stringify(store.clips), before, 'as before');
        equal([store.canUndo, store.undo()], [false, []], 'nothing left to undo');

        store.clearUnpinned();
        await store.add(plain('new'));
        equal(store.undo().length, 4, 'cleared clips');
        equal(texts(store), ['12 Main Street', '1 Office Road', 'new', '', 'a', 'b', 'c'],
            'the new clip stays first');
        equal(decode((await store.readFormats(picture.id))[0].bytes), 'PNG', 'file');
        await store.flush();
        equal(blobs(store._dir.get_path()).length, 4, 'files');
        equal((await open(store._dir.get_path())).clips, store.clips, 'after a restart');
    },

    async 'undoes the removal of something copied again'() {
        const store = await open();
        const quill = await store.addQuill('name', 'x');
        store.remove(quill.id);
        await store.add(plain('x'));
        equal(store.undo(), [quill.id], 'entry');
        equal(store.clips.map(({tag}) => tag), ['name'], 'the entry replaces the copy');

        const other = await store.addQuill('other', 'x');
        store.remove(other.id);
        equal(store.undo(), [other.id], 'one value with two names');

        const clip = await store.add(html('y', '<i>y</i>'));
        store.remove(clip.id);
        const again = await store.add(html('y', '<b>y</b>'));
        store.setPinned(again.id, true);
        equal([store.undo(), store.clips.length], [[], 3], 'the pinned copy stays');
        await store.flush();
        equal(blobs(store._dir.get_path()), [again.formats[0].blob], 'files');
    },

    async 'deletes removed clips for good after a time'() {
        const store = await open(undefined, {undoTime: 700});
        const dir = store._dir.get_path();
        await store.add(html('a', '<b>'));
        const picture = await store.add(image('PNG'));
        let undoable = null;
        store.connect(() => {
            undoable = store.canUndo;
        });
        store.remove(picture.id);
        await store.flush();
        equal([undoable, blobs(dir).length], [true, 2], 'waiting');
        await sleep(750);
        equal([store.canUndo, store.undo()], [false, []], 'too late');
        await sleep(2000);
        equal([undoable, blobs(dir).length, store._tidyId], [false, 1, 0],
            'reported, deleted, and no timer left');
    },

    async 'deletes removed clips for good when it ends'() {
        const store = await open();
        const dir = store._dir.get_path();
        await store.add(image('1'));
        await store.add(html('2', '<b>'));
        await store.add(html('kept', '<b>'));
        store.remove(store.clips[1].id);
        store.remove(store.clips[1].id);
        await store.flush();
        equal(blobs(dir).length, 3, 'waiting');
        store.destroy();
        await store.flush();
        equal([blobs(dir).length, store._tidyId], [1, 0], 'deleted');

        // As after a crash: the index no longer names the file, but it is there.
        write(`${dir}/blobs/left-over`, 'x');
        equal(texts(await open(dir)), ['kept'], 'the rest stays');
        equal(blobs(dir).length, 1, 'deleted at the next start');
    },

    async 'clears old clips by itself'() {
        const DAY = 24 * 60 * 60 * 1000;
        const store = await open();
        for (const text of ['old', 'soon', 'new'])
            await store.add(html(text, '<b>'));
        const quill = await store.addQuill('name', 'x');
        const pinned = await store.add(plain('pinned'));
        store.setPinned(pinned.id, true);
        const age = (text, ms) => {
            store.clips.find(clip => clip.text === text).used = Date.now() - ms;
        };
        [quill.text, 'pinned', 'old'].forEach(text => age(text, 400 * DAY));
        age('soon', 365 * DAY - 500);
        store.setAutoClearDays(0);
        equal([store.clips.length, store._tidyId], [5, 0], 'never');
        store.setAutoClearDays(365);
        equal(texts(store), ['x', 'pinned', 'new', 'soon'], 'at once');
        equal(store.canUndo, false, 'not undoable');
        await sleep(2700);
        equal(texts(store), ['x', 'pinned', 'new'], 'when the time comes');
        ok(store._tidyId > 0, 'the timer waits for the next one');
        equal(blobs(store._dir.get_path()).length, 1, 'files');
        store.setPinned(pinned.id, false);
        equal(texts(store), ['x', 'pinned', 'new'], 'an old clip stays when it is unpinned');
        store.destroy();
        equal(store._tidyId, 0, 'no timer left');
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
        await sleep(800);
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
        store.destroy();
        await store.flush();
        equal([blobs(dir), GLib.file_test(`${dir}/outside`, GLib.FileTest.EXISTS)],
            [[], true], 'after removal');
    },
}, () => GLib.spawn_command_line_sync(`rm -rf ${root}`));
