// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';

import {fold} from './search.js';

Gio._promisify(Gio.File.prototype, 'load_contents_async');

// Numbered as in emoji.json.
const GROUPS = [
    {id: 0, name: 'Smileys', icon: 'emoji-people-symbolic'},
    {id: 1, name: 'People', icon: 'emoji-body-symbolic'},
    {id: 3, name: 'Animals and Nature', icon: 'emoji-nature-symbolic'},
    {id: 4, name: 'Food and Drink', icon: 'emoji-food-symbolic'},
    {id: 5, name: 'Travel and Places', icon: 'emoji-travel-symbolic'},
    {id: 6, name: 'Activities', icon: 'emoji-activities-symbolic'},
    {id: 7, name: 'Objects', icon: 'emoji-objects-symbolic'},
    {id: 8, name: 'Symbols', icon: 'emoji-symbols-symbolic'},
    {id: 9, name: 'Flags', icon: 'emoji-flags-symbolic'},
];

export class EmojiIndex {
    constructor() {
        this.recent = [];
        this.groups = GROUPS;
        this._entries = [];
    }

    async load(file) {
        const [contents] = await file.load_contents_async(null);
        this._entries = JSON.parse(new TextDecoder().decode(contents)).map(
            ({c, n, k, g}) => {
                // Spaces around every word let includes() find whole words
                // (' cat ') and word starts (' cat').
                const name = ` ${fold(n).replace(/[:,.“”()]/g, '')} `;
                return {
                    result: {c, n},
                    group: g,
                    name,
                    words: `${name}${fold(k.join(' '))} `,
                };
            });
    }

    list(group) {
        return this._entries.filter(entry => entry.group === group)
            .map(entry => entry.result);
    }

    // An empty query lists the recent emoji, then all others.
    search(query, limit) {
        const words = fold(query).split(/\s+/).filter(word => word);
        const phrase = ` ${words.join(' ')} `;
        const recent = new Map(this.recent.map((c, index) => [c, index]));

        const matches = [];
        for (const {result, name, words: haystack} of this._entries) {
            const rank = name === phrase
                ? 0 : Math.max(1, ...words.map(word => rankWord(word, haystack)));
            if (rank < Infinity) {
                matches.push({
                    result,
                    rank,
                    recent: recent.get(result.c) ?? recent.size,
                    inName: name.includes(phrase) ? 0 : 1,
                });
            }
        }
        // The sort is stable, so the table's own order decides the rest.
        matches.sort((a, b) => a.rank - b.rank || a.recent - b.recent || a.inName - b.inName);
        return matches.slice(0, limit).map(match => match.result);
    }
}

// Lower is better. 0 is left for a query equal to the whole name.
function rankWord(word, haystack) {
    if (!haystack.includes(word))
        return Infinity;
    if (haystack.includes(` ${word} `))
        return 1;
    return haystack.includes(` ${word}`) ? 2 : 3;
}
