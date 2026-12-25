// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {EmojiIndex} from '../../src/extension/lib/emoji.js';
import {fold, search} from '../../src/extension/lib/search.js';
import {equal, ok, run, sourceDir} from './testing.js';

const emoji = new EmojiIndex();
await emoji.load(Gio.File.new_for_path(`${sourceDir}/emoji.json`));

const clip = (text, tag = '') => ({id: text, kind: 'text', text, tag, pinned: tag !== ''});
const clips = [
    clip('12 Main Street', 'home address'),
    clip('me@example.org', 'mail'),
    clip('mail the Café report'),
    clip('plain'),
];
const find = (query, options = {}) =>
    search({query, scope: 'all', first: 'clipboard', clips, emoji, ...options});
const texts = results => results.map(result => result.clip?.text ?? result.emoji.c);
const names = (query, limit = 5) => emoji.search(query, limit).map(({n}) => n);

await run({
    'folds case, accents and apostrophes only'() {
        equal(fold('CAFÉ ’ ^ ` ñ'), "cafe ' ^ ` n", 'fold');
    },

    'ranks tags first'() {
        const results = find('mail');
        equal(texts(results).slice(0, 2), ['me@example.org', 'mail the Café report'], 'exact tag');
        equal(results[0].type, 'quill', 'type');
        equal(texts(find('ho'))[0], '12 Main Street', 'tag prefix');
        equal(find('MAIL', {first: 'quill', scope: 'quill'}).length, 1, 'quill scope');
    },

    'needs every word, in any order'() {
        equal(texts(find('report cafe', {scope: 'clipboard'})), ['mail the Café report'], 'words');
        equal(texts(find('street home', {scope: 'quill'})), ['12 Main Street'], 'tag and text');
        equal(find('report missing', {scope: 'clipboard'}), [], 'no match');
    },

    'lists the opened tab first'() {
        const many = Array.from({length: 100}, (_, i) => clip(`heart ${i}`));
        const byClipboard = find('heart', {clips: many}).map(({type}) => type);
        equal([byClipboard.length, byClipboard[0], byClipboard.at(-1)],
            [60, 'clip', 'emoji'], 'both kinds are shown');
        equal(find('heart', {clips: many, first: 'quill'})[0].type, 'emoji', 'quill first');
    },

    'lists everything for an empty query'() {
        equal(find('').map(({type}) => type), ['clip', 'clip', 'clip', 'clip'], 'clipboard');
        equal(find('', {first: 'quill', limit: 3}).map(({type}) => type),
            ['quill', 'quill', 'emoji'], 'quill');
        equal(find(' ', {scope: 'emoji'}).length, 60, 'emoji');
    },

    'a tagged clip appears once'() {
        equal(find('example').filter(({clip: c}) => c).map(({type}) => type), ['quill'], 'all');
        equal(find('example', {scope: 'clipboard'})[0].type, 'clip', 'clipboard scope');
    },

    'leaves out tabs that are off'() {
        const types = tabs => [...new Set(find('mail', {tabs}).map(({type}) => type))];
        equal(types(['clipboard', 'quill']), ['quill', 'clip'], 'no emoji');
        equal(types(['clipboard']), ['clip'], 'a tagged clip is still a clip');
        equal(types(['emoji']), ['emoji'], 'only emoji');

        const listed = (first, tabs) =>
            [...new Set(find('', {first, tabs}).map(({type}) => type))];
        equal(listed('clipboard', ['quill', 'emoji']), ['quill', 'emoji'], 'no clipboard');
        equal(listed('quill', ['clipboard']), ['clip'], 'only the clipboard');
        equal(listed('quill', ['clipboard', 'emoji']), ['emoji'], 'no Quill');
    },

    'follows edits of a clip'() {
        const edited = clip('before');
        equal(find('before', {clips: [edited], scope: 'clipboard'}).length, 1, 'before');
        edited.text = 'after';
        equal(find('after', {clips: [edited], scope: 'clipboard'}).length, 1, 'after');
    },

    'finds emoji by meaning'() {
        ok(names('sad').some(name => name.endsWith('face')), 'sad face');
        equal(names('red heart', 1), ['red heart'], 'exact name');
        equal(names('dog', 1), ['dog'], 'name before keyword');
        equal(names('pinata', 1), ['piñata'], 'accents');
        equal(names('flag india', 1), ['flag: India'], 'punctuation');
        ok(names('sunfl').includes('sunflower'), 'prefix');
        equal(names('qqqq'), [], 'no match');
    },

    'puts recent emoji first among equals'() {
        emoji.recent = ['😭'];
        ok(names('crying').includes('loudly crying face'), 'found');
        equal(names('crying', 1), ['loudly crying face'], 'recent first');
        equal(names('', 1), ['loudly crying face'], 'empty query');
        emoji.recent = ['😄'];
        equal(names('smile', 1), ['grinning face with smiling eyes'], 'keyword equals name word');
        emoji.recent = ['😃'];
        equal(names('grinning face', 1), ['grinning face'], 'exact name still wins');
        emoji.recent = [];
    },

    'every group has emoji'() {
        const sizes = emoji.groups.map(({id}) => emoji.list(id).length);
        ok(sizes.every(size => size > 0), 'sizes');
        equal(sizes.reduce((a, b) => a + b), emoji.search('', 5000).length, 'total');
    },

    'is fast enough to run on every key press'() {
        const many = Array.from({length: 1000},
            (_, i) => clip(`${i} ${'Some copied text, café. '.repeat(40)}`));
        const time = query => {
            const start = GLib.get_monotonic_time();
            find(query, {clips: many});
            return (GLib.get_monotonic_time() - start) / 1000;
        };
        const cold = time('x');
        const samples = ['s', 'sa', 'sad', 'sad f', 'copied text', 'zzz', 'e', '', 'cafe 99']
            .flatMap(query => Array.from({length: 20}, () => time(query)))
            .sort((a, b) => a - b);
        const [median, worst] = [samples[samples.length >> 1], samples.at(-1)];
        print(`# first ${cold} ms, median ${median} ms, slowest ${worst} ms`);
        // Far above the 5 ms target, so that a busy build machine does not fail.
        ok(median < 20, 'median search time');
    },
});
