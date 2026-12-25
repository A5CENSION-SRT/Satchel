// SPDX-License-Identifier: GPL-3.0-or-later
//
// Decides what the list shows in answer to a search.

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {search} from '../lib/search.js';

const MAX_RESULTS = 3000;

// `words` is the query without filters, `group` an emoji group or null, `first`
// what the All tab starts with. `onNewQuill` is called with a name, or with
// nothing to use the words of the search.
export function findResults({
    query, words, scope, group, first, tabs, store, emojiIndex, onNewQuill, onKeepNote,
}) {
    if (scope === 'emoji' && !query && group !== null)
        return emojiIndex.list(group).map(emoji => ({type: 'emoji', emoji}));

    const results = search({
        query,
        scope,
        first,
        clips: store.clips,
        emoji: emojiIndex,
        limit: MAX_RESULTS,
        tabs,
    });

    const lacksQuill = !results.some(({type}) => type === 'quill');
    const inQuill = scope === 'quill';
    const offers = [];
    if (inQuill && !query && lacksQuill) {
        for (const [label, icon] of [
            [_('Address'), 'mark-location-symbolic'],
            [_('Email'), 'mail-unread-symbolic'],
            [_('Phone number'), 'call-start-symbolic'],
        ])
            offers.push({label, icon, run: () => onNewQuill(label)});
    }

    const canAddQuill = tabs.includes('quill') && ['all', 'quill'].includes(scope);
    if (canAddQuill && (words ? lacksQuill : inQuill && !query)) {
        offers.push({
            label: _('New Quill entry'),
            icon: 'list-add-symbolic',
            shortcut: _('Ctrl+N'),
            run: () => onNewQuill(),
        });
    }
    if (words && results.length === 0) {
        offers.push({
            label: _('Keep as a note'),
            icon: 'document-edit-symbolic',
            shortcut: _('Ctrl+Enter'),
            run: onKeepNote,
        });
    }
    return [...results, ...offers.map(action => ({type: 'action', action}))];
}
