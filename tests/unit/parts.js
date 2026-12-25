// SPDX-License-Identifier: GPL-3.0-or-later

import {joinClips, linesToUris, urisToLines} from '../../src/extension/lib/parts.js';
import {equal, run} from './testing.js';

const text = value => ({kind: 'text', text: value});
const files = value => ({kind: 'files', text: value});
const image = {kind: 'image', text: ''};
const parts = (...args) => joinClips(...args).map(part => [part.kind, part.text]);

await run({
    'joins what can be pasted at once'() {
        equal(parts([]), [], 'nothing');
        equal(parts([text('a')]), [['text', 'a']], 'one text');
        equal(parts([text('a\n'), {kind: 'link', text: 'https://a.org'}, text(' b')]),
            [['text', 'a\nhttps://a.org\n b']], 'texts, without empty lines between them');
        equal(parts([files('/a'), files('/b\n/c')]), [['files', '/a\n/b\n/c']], 'files');
    },

    'keeps the order of different kinds'() {
        equal(parts([text('a'), image, image, text('b'), files('/c')]),
            [['text', 'a'], ['image', ''], ['image', ''], ['text', 'b'], ['files', '/c']], 'mixed');
        equal(joinClips([text('a'), image])[1].clip === image, true, 'the clip of an image');
    },

    'pastes files as text when asked to'() {
        equal(parts([text('a'), files('/b')], true), [['text', 'a\n/b']], 'plain');
    },

    'converts between paths and addresses'() {
        const uris = ['file:///tmp/a%20%23b.txt', 'https://example.org/x%2Fy', 'file:///%C3%BC'];
        const lines = '/tmp/a #b.txt\nhttps://example.org/x%2Fy\n/ü';
        equal(urisToLines(uris), lines, 'to lines');
        equal(linesToUris(lines), uris, 'and back');
    },
});
