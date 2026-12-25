// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {EmojiIndex} from '../../src/extension/lib/emoji.js';
import {FILTERS, findMatches, fold, search} from '../../src/extension/lib/search.js';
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
const chars = (query, limit) => emoji.search(query, limit).map(({c}) => c);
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
        equal(find('').map(({type}) => type), ['clip', 'clip', 'quill', 'quill'],
            'the clipboard, and Quill after it');
        equal(find('', {first: 'quill', limit: 3}).map(({type}) => type),
            ['quill', 'quill', 'emoji'], 'quill');
        equal(find(' ', {scope: 'emoji'}).length, 60, 'emoji');
    },

    'a tagged clip appears once'() {
        equal(find('example').filter(({clip: c}) => c).map(({type}) => type), ['quill'], 'all');
        equal(texts(find('', {scope: 'clipboard'})), ['mail the Café report', 'plain'],
            'not in the clipboard');
        equal(find('example', {scope: 'clipboard'}).map(({type}) => type), ['quill'],
            'where a search finds it');
        equal(find('', {scope: 'clipboard', tabs: ['clipboard']}).length, 4, 'Quill is off');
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

    'filters by kind, note and pin'() {
        const of = (kind, text, more = {}) => ({...clip(text), kind, ...more});
        const mixed = [
            of('phone', '555 123 4567', {tag: 'work', pinned: true}),
            of('text', 'buy a cat', {note: true, pinned: true}),
            of('link', 'https://cat.org', {pinned: true}),
            of('link', 'https://dog.org'),
            of('files', '/tmp/cat.txt'),
            of('text', 'file:///tmp'),
            of('image', ''),
        ];
        const filtered = (query, options) => texts(find(query, {clips: mixed, ...options}));
        const cases = {
            'link:': ['https://cat.org', 'https://dog.org'],
            'link: cat': ['https://cat.org'],
            ' Link:cat': ['https://cat.org'],
            'link: pinned:': ['https://cat.org'],
            'phone: link: pinned:': ['https://cat.org', '555 123 4567'],
            'pinned: note:': ['buy a cat'],
            'text: file: cat': ['buy a cat', '/tmp/cat.txt'],
            'image:': [''],
            'color:': [],
            'image: cat': [],
            'phone: work': ['555 123 4567'],
        };
        for (const [query, expected] of Object.entries(cases))
            equal(filtered(query), expected, query);
        equal(filtered('phone:', {scope: 'clipboard'}).length, 1, 'clipboard scope');
        equal(filtered('phone:', {first: 'quill'}).length, 1, 'quill first');
        equal(filtered('link:', {scope: 'emoji'}), [], 'no emoji');
        equal(filtered('file:///tmp'), ['file:///tmp'], 'an address is not a filter');
        equal(filtered('cat link:'), [], 'only at the start');
        for (const {id} of FILTERS)
            find(`${id}: x`).forEach(({clip: c}) => ok(c, id));
    },

    'finds what to highlight in the original text'() {
        const marked = (text, query) => findMatches(text, query)
            .map(([start, end]) => text.slice(start, end));
        const cases = [
            ['Hello hello', 'HELLO', ['Hello', 'hello']],
            ['abcabc', 'bc ab', ['abcabc']],
            ['aaa', 'aa', ['aa']],
            ['nothing', 'x', []],
            ['nothing', ' ', []],
            ['', 'x', []],
            ['Café au lait', 'cafe LAIT', ['Café', 'lait']],
            ['cafe\u0301 noir', 'cafe noir', ['cafe\u0301', 'noir']],
            ['cafe\u0301 noir', 'caf', ['caf']],
            ['CAFE\u0301', 'é', ['E\u0301']],
            ['👩‍🚀🎉 é party', 'party', ['party']],
            ['Straße é', 'straße', ['Straße']],
            ['İstanbul', 'istan', ['İstan']],
            ['ΟΔΟΣ 1', 'οδος', ['ΟΔΟΣ']],
            ['it’s', "it's", ['it’s']],
            ['한글', '하', ['한']],
            ['see https://a.org', 'link: a.org', ['a.org']],
            ['a.b*c', '.b*', ['.b*']],
        ];
        for (const [text, query, expected] of cases)
            equal(marked(text, query), expected, `${text} / ${query}`);
        equal(findMatches('👍 ok', 'ok'), [[3, 5]], 'string indices');
    },

    'finds emoji by meaning'() {
        ok(names('sad').some(name => name.endsWith('face')), 'sad face');
        equal(names('red heart', 1), ['red heart'], 'exact name');
        equal(names('whale', 1), ['whale'], 'exact name before part of a name');
        equal(names('pinata', 1), ['piñata'], 'accents');
        equal(names('flag india', 1), ['flag: India'], 'punctuation');
        ok(names('sunfl').includes('sunflower'), 'prefix');
        equal(names('qqqq'), [], 'no match');
    },

    'lists common emoji first'() {
        const firsts = {
            'heart': '❤️', 'red heart': '❤️', 'hea': '❤️', 'love': '❤️', 'smile': '😊',
            'laugh': '😂', 'sad': '😭', 'cry': '😭', 'think': '🤔', 'kiss': '😘', 'dog': '🐶',
            'cat': '🐱', 'car': '🚗', 'x': '❌', 'star': '⭐', 'fire': '🔥', 'ok': '👌',
            'thumbs': '👍', 'thanks': '🙏', 'party': '🎉', 'birthday': '🎉', 'money': '💰',
            'hi': '👋', 'phone': '📱', 'india': '🇮🇳',
        };
        for (const [query, expected] of Object.entries(firsts))
            equal(chars(query, 1), [expected], query);
        equal(chars('', 2), ['😂', '❤️'], 'empty query');
        const hearts = chars('heart', 5000);
        ok(['💘', '🫀', '👩‍❤️‍👨'].every(c => hearts.includes(c)), 'rare ones are listed too');
        ok(hearts.indexOf('🫀') > hearts.indexOf('💔'), 'further down');
    },

    'weighs how much an emoji is used'() {
        const use = (c, times) => {
            for (let i = 0; i < times; i++)
                emoji.use(c);
        };
        const count = chars('heart', 5000).length;
        use('💘', 1);
        equal(chars('heart', 1), ['❤️'], 'one use is not enough');
        equal(chars('', 2), ['💘', '😂'], 'but it leads the list without a query');
        use('💘', 2);
        equal(chars('heart', 2), ['💘', '❤️'], 'three are');
        equal(chars('heart', 5000).length, count, 'nothing is left out');
        use('❤️', 5);
        equal(chars('heart', 2), ['❤️', '💘'], 'what is used more now comes first');
        use('🐳', 40);
        equal(chars('heart', 1), ['❤️'], 'and stays first');
        ok(emoji.usage['💘'] < 1, 'use fades');
        use('🐳', 100);
        equal(Object.keys(emoji.usage), ['🐳'], 'and is forgotten');

        // The "art" in "heart" is no match for the word "art".
        emoji.usage = {'❤️': 33};
        const art = chars('art', 5000);
        ok(art.indexOf('❤️') > art.indexOf('🥋'), 'real matches stay above parts of words');

        emoji.usage = {};
        for (const {c} of emoji.list(0).concat(emoji.list(1)).slice(0, 300))
            emoji.use(c);
        ok(Object.keys(emoji.usage).length < 80, 'only so many are kept');
        emoji.usage = {};
    },

    'ignores punctuation in emoji names'() {
        for (const query of ['thumbs-up', 'Thumbs, up', '(thumbs) up:', 'thumbs up.'])
            equal(names(query, 1), ['thumbs up'], query);
        equal(names('flag: Côte d’Ivoire', 1), ['flag: Côte d’Ivoire'], 'flag');
        equal([names('-'), names(': .')], [[], []], 'nothing but punctuation');
        equal(texts(find('me@example.org')), ['me@example.org'], 'clips are not affected');
    },

    'finds every emoji by its full name'() {
        const all = emoji.search('', 5000);
        ok(all.length > 1800, 'about as many as there are');
        const missing = all.filter(({c, n}) => !chars(n, 20).includes(c));
        equal(missing.map(({n}) => n), [], 'among the first 20');
    },

    'every group has emoji'() {
        const sizes = emoji.groups.map(({id}) => emoji.list(id).length);
        ok(sizes.every(size => size > 0), 'sizes');
        equal(sizes.reduce((a, b) => a + b), emoji.search('', 5000).length, 'total');
    },

    'searches the start of a long clip'() {
        const at = position => clip(`${'x '.repeat(position / 2)}needle`);
        equal(find('needle', {scope: 'clipboard', clips: [at(9000)]}).length, 1, 'within 10,000 characters');
        equal(find('needle', {scope: 'clipboard', clips: [at(11_000)]}).length, 0, 'not beyond');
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
        print(`# first ${cold} ms`);
        for (const query of ['s', 'sa', 'sad f', 'copied text', 'zzz', 'e', '', 'cafe 99',
            'link: a', 'text:', 'a b c d e f']) {
            const times = Array.from({length: 20}, () => time(query)).sort((a, b) => a - b);
            print(`# "${query}": median ${times[10]} ms, slowest ${times.at(-1)} ms`);
            // The target is 5 ms. The median of each query leaves out pauses of a
            // busy build machine, but not a query that is always slow.
            ok(times[10] < 10, `time for "${query}"`);
        }

        const start = GLib.get_monotonic_time();
        many.slice(0, 60).forEach(({text}) => findMatches(text.slice(0, 300), 'e café'));
        const highlighting = (GLib.get_monotonic_time() - start) / 1000;
        print(`# highlighting 60 rows ${highlighting} ms`);
        ok(highlighting < 50, 'highlighting time');
    },
});
