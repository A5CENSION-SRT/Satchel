// SPDX-License-Identifier: GPL-3.0-or-later

import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {detectKind} from '../../src/extension/lib/content.js';
import {Store} from '../../src/extension/lib/store.js';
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
async function waitFor(condition) {
    for (let i = 0; i < 1000 && !condition(); i++)
        await sleep(2);
    ok(condition(), 'happens in time');
}

const texts = store => store.clips.map(clip => clip.text);
const decode = data => new TextDecoder().decode(data.toArray());
const write = (path, content) => GLib.file_set_contents(path, content);
const writeIndex = (dir, clips) => write(`${dir}/clips.json`, JSON.stringify({version: 1, clips}));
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

const dirs = new WeakMap();
const dirOf = store => dirs.get(store);

async function open(dir = newDir(), options = {}) {
    const store = new Store({dir, ...options});
    dirs.set(store, dir);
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
            [' \n', ['image/png'], 'image'],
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
        const dir = dirOf(store);
        await store.add(html('rich', '<b>rich</b>'));
        const picture = await store.add(image('PNG'));
        const quill = await store.addQuill('home', '12 Main Street');
        await store.flush();

        const again = await open(dir);
        equal([again.clips, again.isDamaged], [store.clips, false], 'clips');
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
        equal(blobs(dirOf(store)).length, 1, 'only the image is left on disk');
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
        equal(blobs(dirOf(store)).length, 2, 'blobs');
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
        const picture = await store.add(image('PNG'));
        store.setText(picture.id, 'text');
        equal(store.get(picture.id).kind, 'image', 'an image has none');
        await store.flush();
        equal(blobs(dirOf(store)).length, 1, 'the old formats are deleted');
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
        writeIndex(dir, ['a', 'b'].map(text => (
            {id: text, kind: 'text', text, formats: [], hash: text, pinned: true, tag: 'same'})));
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
        equal((await open(dirOf(store))).clips, store.clips, 'after a restart');
    },

    async 'loads an index from before notes, apps and phone numbers'() {
        const dir = newDir();
        GLib.mkdir_with_parents(`${dir}/blobs`, 0o700);
        writeIndex(dir, [
            {id: '1', kind: 'text', text: '+91 98765 43210', formats: [], hash: 'old',
                pinned: true, tag: 'phone', created: 5, used: 6},
            {id: '2', kind: 'text', text: 'plain', formats: [], hash: 'kept',
                pinned: false, tag: '', created: 7, used: 8},
        ]);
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
        equal((await open(dirOf(store))).clips, store.clips, 'after a restart');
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
        equal(readIndex(dirOf(store)).clips.length, 3, 'removed from the index');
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
        equal(blobs(dirOf(store)).length, 4, 'files');
        equal((await open(dirOf(store))).clips, store.clips, 'after a restart');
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
        equal(blobs(dirOf(store)), [again.formats[0].blob], 'files');
    },

    async 'deletes removed clips for good after a time'() {
        const store = await open(undefined, {undoTime: 700});
        const dir = dirOf(store);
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

    async 'can undo a removal after a restart'() {
        const store = await open();
        const dir = dirOf(store);
        for (const content of ['1', '2', '3'])
            await store.add(image(content));
        const ids = store.clips.map(({id}) => id);
        store.remove(ids[1]);
        // The screen lock turns extensions off and on.
        store.destroy();
        const again = await open(dir);
        equal([again.clips.length, again.canUndo, blobs(dir).length], [2, true, 3], 'waiting');
        equal(again.undo(), [ids[1]], 'comes back');
        equal(again.clips.map(({id}) => id), ids, 'in its place');
        again.remove(ids[0]);
        again.destroy();

        await again.flush();
        const index = readIndex(dir);
        const withDeadline = async deadline => {
            const copy = newDir();
            GLib.spawn_command_line_sync(`cp -r ${dir} ${copy}`);
            index.removals[0].deadline = deadline;
            write(`${copy}/clips.json`, JSON.stringify(index));
            const later = await open(copy);
            return [later.canUndo, blobs(copy).length];
        };
        equal(await withDeadline(Date.now() + 60_000), [true, 3], 'in time');
        equal(await withDeadline(Date.now() - 1), [false, 2], 'too late');
        equal(await withDeadline(Date.now() + 3600_000), [false, 2], 'after the clock was set back');

        // As after a crash: the index no longer names the file, but it is there.
        write(`${dir}/blobs/left-over`, 'x');
        await open(dir);
        ok(!blobs(dir).includes('left-over'), 'files without a clip are deleted');
    },

    async 'can undo losing a name or a text'() {
        const store = await open();
        const quill = await store.addQuill('address', 'old street');
        await store.addQuill('other', 'x');
        store.setPinned(quill.id, false);
        equal(store.quillNamed('address'), null, 'the name is gone');
        store.undo();
        equal(store.clips.map(({tag, text}) => [tag, text]),
            [['address', 'old street'], ['other', 'x']], 'and back in its place');

        await store.addQuill('Address', 'new street');
        equal(store.quillNamed('address').text, 'new street', 'replaced');
        store.undo();
        equal(store.clips.map(({tag, text}) => [tag, text]),
            [['address', 'old street'], ['other', 'x'], ['', 'new street']],
            'the old text is back, and the new one in the history');
    },

    async 'does not lose a newer text by undo'() {
        const store = await open();
        await store.addQuill('iban', 'v1');
        await store.addQuill('iban', 'v2');
        store.setText(store.quillNamed('iban').id, 'v3');
        store.undo();
        equal(store.clips.map(({tag, pinned, note, text}) => [tag, pinned, note, text]),
            [['iban', true, false, 'v1'], ['', false, false, 'v3']], 'v3 goes to the history');

        const note = await store.addNote('milk');
        store.remove(note.id);
        await store.addNote('milk');
        store.undo();
        equal(texts(store).filter(text => text === 'milk').length, 1, 'a note made again is not doubled');
    },

    async 'loads the rest when a part is damaged'() {
        const dir = newDir();
        GLib.mkdir_with_parents(`${dir}/blobs/unreadable`, 0o700);
        const entry = (id, more) => ({id, kind: 'text', text: id, hash: id, formats: [], ...more});
        write(`${dir}/clips.json`, JSON.stringify({version: 1,
            clips: [entry('good'), entry('long', {text: '', textBlob: 'unreadable'})],
            removals: [null, {clips: 5}, {clips: [entry('SECRET')], order: [], deadline: 1}]}));
        const store = await open(dir);
        equal(texts(store), ['good'], 'the good one');
        await store.flush();
        const saved = readIndex(dir);
        equal([saved.clips.map(({id}) => id), saved.removals, blobs(dir)],
            [['good', 'long'], [], ['unreadable']], 'the unreadable one is kept, the old removal is not');
        write(`${dir}/clips.json`, JSON.stringify({version: 1, clips: [], removals: 7}));
        equal((await open(dir)).clips, [], 'removals that are no list');
    },

    async 'leaves no file of a clip dropped during a save'() {
        const store = await open(undefined, {historyLimit: 1});
        const dir = dirOf(store);
        await store.add(plain('long '.repeat(10_000)));
        const saving = store.flush();
        store._discard(store.clips);
        store._dirty = true;
        await saving;
        await store.add(plain('x'));
        await store.flush();
        equal(blobs(dir), [], 'no files');
    },

    async 'saves the newest text when it changes during a save'() {
        const store = await open();
        const {id} = await store.add(plain('old '.repeat(10_000)));
        const writing = store._files.writeBlob.bind(store._files);
        store._files.writeBlob = async data => {
            store._files.writeBlob = writing;
            const blob = await writing(data);
            store.setText(id, 'new '.repeat(10_000));
            return blob;
        };
        await store.flush();
        await store.flush();
        const again = await open(dirOf(store));
        ok(again.get(id).text.startsWith('new'), 'not the one that was being written');
        equal(blobs(dirOf(store)).length, 1, 'and the old file is gone');
    },

    async 'keeps long texts out of the index'() {
        const store = await open();
        const dir = dirOf(store);
        const long = 'long text é '.repeat(100_000);
        const {id} = await store.add(plain(long));
        await store.flush();
        ok(GLib.file_get_contents(`${dir}/clips.json`)[1].length < 1000, 'small index');
        equal(blobs(dir).length, 1, 'one file');
        await store.add(plain('short'));
        await store.flush();
        equal(blobs(dir).length, 1, 'written once');

        const again = await open(dir);
        equal(again.get(id).text === long, true, 'read again');
        await again.add(plain(long));
        equal(again.clips.length, 2, 'recognised as the same');
        again.setText(id, 'now short');
        await again.flush();
        equal([blobs(dir).length, again.get(id).textBlob], [0, ''], 'file deleted');
    },

    async 'copes with file names that are not valid text'() {
        const store = await open();
        const uri = 'file:///home/me/private%E9.txt';
        const clip = await store.add({text: '', formats: [
            {mime: 'text/uri-list', bytes: bytes(`${uri}\r\n`)}]});
        equal([clip.kind, clip.text], ['files', uri], 'kept by its address');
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
        equal(blobs(dirOf(store)).length, 1, 'files');
        store.setPinned(pinned.id, false);
        equal(texts(store), ['x', 'pinned', 'new'], 'an old clip stays when it is unpinned');
        store.destroy();
        equal(store._tidyId, 0, 'no timer left');
    },

    async 'reports and saves every kind of change'() {
        const id = (store, text) => store.clips.find(clip => clip.text === text).id;
        const changes = {
            pin: store => store.setPinned(id(store, 'a'), true),
            unpin: store => store.setPinned(id(store, 'pinned'), false),
            name: store => store.setTag(id(store, 'a'), 'name'),
            edit: store => store.setText(id(store, 'a'), 'edited'),
            move: store => store.move(id(store, 'a'), 1),
            use: store => store.touch(id(store, 'b')),
            remove: store => store.remove(id(store, 'a'), id(store, 'b')),
            clear: store => store.clearUnpinned(),
            limit: store => store.setHistoryLimit(1),
            age: store => {
                store.get(id(store, 'b')).used = 0;
                store.setAutoClearDays(1);
            },
            note: store => store.addNote('note'),
            quill: store => store.addQuill('quill', 'value'),
            undo: store => store.undo(),
        };
        for (const [name, change] of Object.entries(changes)) {
            const store = await open();
            for (const text of ['c', 'b', 'a', 'pinned'])
                await store.add(plain(text));
            store.setPinned(id(store, 'pinned'), true);
            if (name === 'undo')
                store.remove(id(store, 'a'));
            await store.flush();
            const before = JSON.stringify(store.clips);
            let calls = 0;
            store.connect(() => calls++);
            await change(store);
            ok(JSON.stringify(store.clips) !== before, `${name} changes something`);
            ok(calls > 0, `${name} is reported`);
            await store.flush();
            equal((await open(dirOf(store))).clips, store.clips, `${name} is saved`);
        }
    },

    async 'ignores a clip that is not there any more'() {
        const store = await open();
        const {id} = await store.add(plain('a'));
        await store.flush();
        let calls = 0;
        store.connect(() => calls++);
        for (const change of ['setPinned', 'setTag', 'setText', 'move', 'touch', 'remove'])
            store[change]('gone', 1);
        store.setPinned(id, false);
        store.setText(id, 'a');
        store.move(id, 3);
        store.setHistoryLimit(50);
        equal([calls, texts(store)], [0, ['a']], 'nothing happens');
        store.destroy();
        store.setTag(id, 'late');
        equal(calls, 0, 'and nothing is reported after the end');
    },

    async 'tells large images apart by all of their data'() {
        const store = await open();
        const large = 'x'.repeat(2.5 * 1024 * 1024);
        for (const end of ['1', '2', '1'])
            await store.add(image(large + end));
        equal(store.clips.length, 2, 'the same start is not enough');
    },

    async 'pins whatever has a name or is a note'() {
        const dir = newDir();
        GLib.mkdir_with_parents(dir, 0o700);
        const entry = (id, more) => ({id, kind: 'text', text: id, hash: id, formats: [], ...more});
        writeIndex(dir, [entry('plain'), entry('pinned', {pinned: true}),
            entry('named', {tag: 'x'}), entry('note', {note: true})]);
        equal((await open(dir)).clips.map(({id, pinned}) => [id, pinned]),
            [['pinned', true], ['named', true], ['note', true], ['plain', false]], 'pins');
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
        equal(readIndex(dirOf(store)).clips.length, 1, 'saved');
    },

    async 'keeps the last changes when restarted at once'() {
        const store = await open();
        const dir = dirOf(store);
        const adding = store.add(html('late', '<b>'));
        store.destroy();
        const again = await open(dir);
        await adding;
        equal(texts(again), ['late'], 'clip');
        equal(blobs(dir).length, 1, 'blob');
        equal([store._saveId, store._tidyId], [0, 0], 'no timer is left');
    },

    async 'saves again after a failed save'() {
        const store = await open(undefined, {retryDelay: 50});
        const index = `${dirOf(store)}/clips.json`;
        await store.add(image('PNG'));
        await store.flush();
        const [blob] = blobs(dirOf(store));
        // A folder in its place can't be replaced, not even by root.
        GLib.unlink(index);
        GLib.mkdir_with_parents(`${index}/in-the-way`, 0o700);
        await store.add(plain('precious'));
        store.remove(store.clips[1].id);
        await fails(store.flush(), 'the failure is reported');
        equal(blobs(dirOf(store)), [blob], 'no file is deleted before the index is saved');

        GLib.spawn_command_line_sync(`rm -r ${index}`);
        await waitFor(() => GLib.file_test(index, GLib.FileTest.EXISTS));
        await store.flush();
        equal(texts(await open(dirOf(store))), ['precious'], 'saved without another change');
    },

    async 'ends well in the middle of a large image'() {
        const store = await open();
        const adding = store.add(image('x'.repeat(5 * 1024 * 1024)));
        await waitFor(() => store._pauseId);
        store.destroy();
        const again = await open(dirOf(store));
        await adding;
        equal([again.clips.length, blobs(dirOf(store)).length], [1, 1], 'kept, and the next one loads');
    },

    async 'copes with a clip that goes away'() {
        const store = await open();
        const picture = await store.add(image('PNG'));
        await store.flush();
        GLib.unlink(store.blobPath(picture.id, 'image/'));
        equal(await store.readFormats(picture.id), [], 'its file is gone');
        equal(await store.readFormats('no such id'), [], 'it is gone');

        const files = {text: '', formats: [
            {mime: 'text/uri-list', bytes: bytes('file:///tmp/a\r\n')}]};
        const {id} = await store.add(files);
        const writing = store._files.writeBlob.bind(store._files);
        store._files.writeBlob = async data => {
            store.remove(id);
            return writing(data);
        };
        const again = await store.add(files);
        equal([store.get(id), store.get(again.id).text], [null, '/tmp/a'],
            'removed while it is copied again');
        store._files.writeBlob = writing;
        equal((await store.readFormats(again.id)).length, 2, 'and complete');
    },

    async 'never overwrites clips that were not loaded'() {
        const first = await open();
        const dir = dirOf(first);
        await first.add(plain('precious'));
        await first.flush();

        const unloaded = new Store({dir});
        await fails(unloaded.add(plain('x')), 'add is refused');
        await fails(unloaded.addQuill('name', 'x'), 'addQuill too');
        await fails(unloaded.addNote('x'), 'and addNote');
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
            const damaged = await open(dir);
            equal([damaged.clips, damaged.isDamaged], [[], true], 'empty, and reported');
        }
        const store = await open(dir);
        ok(!store.isDamaged, 'a new index is fine');
        ok(GLib.file_test(`${dir}/clips.json.broken`, GLib.FileTest.EXISTS), 'first');
        ok(GLib.file_test(`${dir}/clips.json.broken.1`, GLib.FileTest.EXISTS), 'second');
        equal(blobs(dir), ['some-blob'], 'blobs stay');

        const old = GLib.DateTime.new_now_utc().add_days(-8);
        write(`${dir}/clips.json`, 'damaged');
        const index = Gio.File.new_for_path(`${dir}/clips.json`);
        index.set_attribute_uint64('time::modified', old.to_unix(), Gio.FileQueryInfoFlags.NONE, null);
        await open(dir);
        equal(blobs(dir), ['some-blob'], 'the week starts when it is found');
        for (const name of ['', '.1', '.2'].map(end => `clips.json.broken${end}`)) {
            Gio.File.new_for_path(`${dir}/${name}`).set_attribute_uint64('time::modified',
                old.to_unix(), Gio.FileQueryInfoFlags.NONE, null);
        }
        await open(dir);
        equal([blobs(dir), GLib.file_test(`${dir}/clips.json.broken`, GLib.FileTest.EXISTS)],
            [[], false], 'all deleted after a week');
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
        writeIndex(dir, [
            null, 7, 'text', {}, {...good, id: 2}, {...good, id: '3', hash: 'h3', text: 'from a newer version', kind: 'odd'},
            {...good, id: '4', formats: null}, {...good, id: '5', kind: 'image', text: '', formats: []},
            good, good,
        ]);
        const store = await open(dir);
        equal(store.clips.map(({kind, text}) => [kind, text]),
            [['text', 'from a newer version'], ['text', 'good']], 'usable entries');
        store.remove('3');
        equal(store.clips[0].formats.map(({blob}) => blob), ['used'], 'formats');
        equal(blobs(dir), ['used'], 'orphans');
        store.remove('1');
        store.destroy();
        await open(dir, {undoTime: 1});
        equal([blobs(dir), GLib.file_test(`${dir}/outside`, GLib.FileTest.EXISTS)],
            [[], true], 'after removal');
    },
}, () => GLib.spawn_command_line_sync(`rm -rf ${root}`));
