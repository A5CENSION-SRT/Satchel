// SPDX-License-Identifier: GPL-3.0-or-later

import {exportQuills, MAX_BACKUP_SIZE, parseQuills} from '../../src/extension/lib/backup.js';
import {equal, run} from './testing.js';

const encode = text => new TextEncoder().encode(text);
const backup = (entries, more = {}) =>
    JSON.stringify({format: 'satchel-quill', version: 1, entries, ...more});
const many = count => Array.from({length: count}, (_, i) => ({tag: `${i}`, text: 'x'}));

function message(callback) {
    try {
        callback();
        return null;
    } catch (e) {
        return e.message;
    }
}

await run({
    'gives back the same entries'() {
        const quills = [
            {tag: 'home address', text: '12 Main Street\n  Bangalore\n'},
            {tag: 'grüße 👋', text: '"quotes" \\ and \u2028 \u0000'},
            {tag: '__proto__', text: '{"a": 1}'},
        ];
        equal(parseQuills(exportQuills(quills)), quills, 'entries');
        equal(parseQuills(exportQuills([])), [], 'none');
        equal(parseQuills(exportQuills(many(5000))).length, 5000, 'many');
        equal(JSON.parse(new TextDecoder().decode(
            exportQuills([{id: '7', tag: 'a', text: 'b'}]))).entries,
            [{tag: 'a', text: 'b'}], 'only the name and the text');
        equal(parseQuills(encode(backup([{tag: ' a ', text: ' b '}]))),
            [{tag: 'a', text: ' b '}], 'only the name is trimmed');
    },

    'rejects anything else as a whole'() {
        const good = {tag: 'a', text: 'b'};
        const cases = [
            ['', 'This is not a backup of Quill entries'],
            ['null', 'This is not a backup of Quill entries'],
            ['[]', 'This is not a backup of Quill entries'],
            ['{"entries": []}', 'This is not a backup of Quill entries'],
            [backup([good]).slice(0, -3), 'This is not a backup of Quill entries'],
            [backup({length: 1}), 'This is not a backup of Quill entries'],
            [backup([good], {version: 2}), 'This backup was made by another version of Satchel'],
            [backup([good], {version: '1'}), 'This backup was made by another version of Satchel'],
            [backup([good, null]), 'Entry 2 is damaged'],
            [backup([good, ['a', 'b']]), 'Entry 2 is damaged'],
            [backup([{tag: 1, text: 'b'}]), 'Entry 1 is damaged'],
            [backup([{tag: 'a'}]), 'Entry 1 is damaged'],
            [backup([good, {tag: ' ', text: 'b'}]), 'Entry 2 needs a name and a text'],
            [backup([{tag: 'a', text: '\n'}]), 'Entry 1 needs a name and a text'],
            [backup([{tag: 'a'.repeat(201), text: 'b'}]), 'The name of entry 1 is too long'],
            [backup([good, {tag: ' Á', text: 'c'}]), 'The name “Á” is used twice'],
            [backup(many(5001)), 'The backup has too many entries'],
            [backup([{tag: 'a', text: 'é'.repeat(MAX_BACKUP_SIZE / 2)}]),
                'The backup is too large'],
        ];
        for (const [json, expected] of cases)
            equal(message(() => parseQuills(encode(json))), expected, json.slice(0, 60));

        const bytes = encode(backup([good]));
        bytes[bytes.indexOf('b'.charCodeAt(0), -10)] = 0xff;
        equal(message(() => parseQuills(bytes)), 'This is not a backup of Quill entries',
            'bytes that are not text');
    },

    'does not export what it could not import'() {
        equal(message(() => exportQuills([{tag: 'a', text: 'b'}, {tag: 'a', text: 'c'}])),
            'The name “a” is used twice', 'two entries with one name');
    },
});
