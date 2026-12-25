// SPDX-License-Identifier: GPL-3.0-or-later

import {PasteStack} from '../../src/extension/lib/pasteStack.js';
import {equal, run} from './testing.js';

await run({
    'returns ids in order and keeps duplicates'() {
        const stack = new PasteStack();
        ['a', 'b', 'a'].forEach(id => stack.push(id));
        equal([stack.next(), stack.next(), stack.next(), stack.next()],
            ['a', 'b', 'a', null], 'order');
    },

    'can be emptied'() {
        const stack = new PasteStack();
        equal([stack.collecting, stack.ids], [false, []], 'at first');
        ['a', 'b'].forEach(id => stack.push(id));
        stack.clear();
        equal([stack.ids, stack.next()], [[], null], 'nothing is left');
    },

    'reports changes until disconnected'() {
        const stack = new PasteStack();
        let calls = 0;
        const handler = stack.connect(() => calls++);
        stack.collecting = true;
        stack.collecting = true;
        stack.push('a');
        stack.next();
        stack.next();
        stack.clear();
        equal(calls, 4, 'calls');
        stack.disconnect(handler);
        stack.push('b');
        equal([calls, stack.ids], [4, ['b']], 'after disconnect');
    },
});
