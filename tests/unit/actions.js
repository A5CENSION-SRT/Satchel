// SPDX-License-Identifier: GPL-3.0-or-later

import {actionsFor, applyAction, parseColor} from '../../src/extension/lib/actions.js';
import {equal, run} from './testing.js';

const text = value => ({kind: 'text', text: value});
const ids = clip => actionsFor(clip).map(({id}) => id);

await run({
    'lists only actions that change something'() {
        equal(ids(text('hello')), ['uppercase', 'title-case'], 'lower case word');
        equal(ids(text('123')), [], 'number');
        equal(ids(text('{"a":1}')).includes('format-json'), true, 'JSON');
        equal(ids(text('{"a":1')).includes('format-json'), false, 'broken JSON');
        equal(ids(text('a'.repeat(50001))), [], 'very long text');
        equal(ids({kind: 'image', text: ''}), [], 'image');
        equal(ids({kind: 'files', text: '/tmp/a'}), [], 'files');
    },

    'opens links only'() {
        equal(applyAction('open-link', {kind: 'link', text: ' https://a.org/x\n'}),
            {uri: 'https://a.org/x'}, 'link');
        equal(applyAction('open-link', text('https://a.org and more')), null, 'text');
        equal(applyAction('unknown', text('a')), null, 'unknown action');
    },

    'writes to an email address'() {
        const address = value => ({kind: 'email', text: value});
        const uri = 'mailto:me@example.org';
        equal(applyAction('write-email', address(' me@example.org')), {uri}, 'address');
        equal(applyAction('write-email', address('MAILTO:me@example.org')), {uri}, 'link');
        equal(applyAction('write-email', text('me@example.org')), null, 'text');
    },

    'calls and copies a phone number'() {
        const phone = value => ({kind: 'phone', text: value});
        equal(applyAction('call-number', phone('+91 98765 43210')),
            {uri: 'tel:+919876543210'}, 'call');
        equal(applyAction('copy-number', phone('(555) 123-4567')),
            {text: '5551234567', copyOnly: true}, 'copy');
        equal(ids(phone('9876543210')), ['call-number'], 'nothing to remove');
        equal(applyAction('call-number', text('9876543210')), null, 'text');
    },

    'formats JSON without changing long numbers'() {
        equal(applyAction('format-json', text('{"id":12345678901234567890,"n":1.0}')),
            {text: '{\n  "id": 12345678901234567890,\n  "n": 1.0\n}'}, 'numbers');
    },

    'changes case'() {
        equal(applyAction('title-case', text("don't PANIC, élan")),
            {text: "Don't Panic, Élan"}, 'title');
        equal(applyAction('uppercase', text('aé')), {text: 'AÉ'}, 'upper');
        equal(applyAction('lowercase', text('AÉ Straße')), {text: 'aé straße'}, 'lower');
        equal(applyAction('trim', text('  a b \n')), {text: 'a b'}, 'trim');
    },

    'parses colours'() {
        const colors = {
            '#fff': 'rgba(255, 255, 255, 1)',
            ' #FF8000 ': 'rgba(255, 128, 0, 1)',
            '#ff800080': 'rgba(255, 128, 0, 0.502)',
            'rgb(1, 2, 3)': 'rgba(1, 2, 3, 1)',
            'rgb(100% 0% 0% / 50%)': 'rgba(255, 0, 0, 0.5)',
            'rgba(1,2,3,.25)': 'rgba(1, 2, 3, 0.25)',
            'hsl(120, 100%, 50%)': 'rgba(0, 255, 0, 1)',
            'hsl(-120deg 100% 25%)': 'rgba(0, 0, 128, 1)',
            'red': null,
            '#12345': null,
            'fff': null,
            'rgb(1, 2)': null,
            'rgb(a, b, c)': null,
            'rgb(1,2,3); color: red': null,
        };
        for (const [input, expected] of Object.entries(colors))
            equal(parseColor(input), expected, input);
    },
});
