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

// Commonly used emoji, the most common first.
const COMMON = [
    '😂', '❤️', '🤣', '👍', '😭', '🙏', '😊', '🥰', '😍', '😘', '🎉', '😁', '💕', '😅',
    '😢', '🔥', '🥺', '😆', '🙂', '😉', '🤔', '🎂', '👏', '🥳', '😎', '👌', '💔', '💪',
    '✨', '👀', '💯', '😀', '😄', '😃', '👋', '🙌', '🤗', '🤷', '🤦', '😱', '😴', '🙄',
    '👎', '✅', '❌', '⭐', '😋', '😡', '😔', '💙', '💜', '💚', '💛', '🖤', '🤍', '🧡',
    '🎁', '💀', '😞', '🎊', '☀️', '🌹', '🤝', '✌️', '🤞', '😬', '😇', '🚀', '💡', '☕',
    '🐶', '🐱', '🚗', '📱', '💰', '🍕', '🎵', '😏', '😜', '🤩', '🤯', '🙃', '😐', '😒',
    '😤', '😳', '😌', '🤤', '🤪', '🤫', '🤭', '🤮', '😷', '🤒', '🤓', '😈', '👻', '💩',
    '🤖', '👑', '💖', '💋', '👉', '👈', '👆', '👇', '✋', '👊', '🫶', '🫡', '🥹', '🫠',
    '💃', '🌸', '🌈', '🌙', '⚡', '❄️', '🌧️', '🌍', '🍻', '🍺', '🍷', '🍔', '🍎', '⚽',
    '🏆', '🎮', '📷', '💻', '✉️', '📞', '📅', '📌', '📝', '📚', '💼', '💸', '🏠', '✈️',
    '🚌', '🚲', '⏰', '🚨', '⚠️', '❓', '❗', '➡️', '🎯', '👶', '🌳', '🎄', '☺️',
];

// Added to the place in the list above; a lower sum is better.
const EXACT_NAME = -50;
const WORD_START = 50;
const ONLY_KEYWORD = 10;
// More than any amount of use makes up for.
const INSIDE_WORD = 100 * COMMON.length;
// Three uses in a row lift an emoji that is not in the list to its top.
const PER_USE = -COMMON.length / 2.5;

// All use counts fade with every use, so what is not used any more sinks again.
// That also limits how many are kept: about 75.
const FADE = 0.97;
const FADED = 0.1;

export class EmojiIndex {
    constructor() {
        this.usage = {};
        this.groups = GROUPS;
        this._entries = [];
    }

    async load(file) {
        const [contents] = await file.load_contents_async(null);
        const common = new Map(COMMON.map((c, index) => [c, index]));
        this._entries = JSON.parse(new TextDecoder().decode(contents)).map(
            ({c, n, k, g}) => {
                // Spaces around every word let includes() find whole words
                // (' cat ') and word starts (' cat').
                const name = ` ${splitWords(n).join(' ')} `;
                return {
                    result: {c, n},
                    group: g,
                    common: common.get(c) ?? common.size,
                    name,
                    words: `${name}${splitWords(k.join(' ')).join(' ')} `,
                };
            });
    }

    list(group) {
        return this._entries.filter(entry => entry.group === group)
            .map(entry => entry.result);
    }

    use(c) {
        const usage = {[c]: 0, ...this.usage};
        for (const used of Object.keys(usage))
            usage[used] *= FADE;
        usage[c]++;
        this.usage = Object.fromEntries(
            Object.entries(usage).filter(([, count]) => count >= FADED));
    }

    // An empty query lists what was used, then the common emoji, then all others.
    search(query, limit) {
        const words = splitWords(query);
        if (words.length === 0 && query.trim())
            return [];
        const phrase = ` ${words.join(' ')} `;
        const perUse = words.length > 0 ? PER_USE : -INSIDE_WORD;

        const matches = [];
        for (const {result, common, name, words: haystack} of this._entries) {
            if (!words.every(word => haystack.includes(word)))
                continue;
            let score = common + perUse * (this.usage[result.c] ?? 0);
            if (name === phrase)
                score += EXACT_NAME;
            else if (!words.every(word => haystack.includes(` ${word}`)))
                score += INSIDE_WORD;
            else if (!words.every(word => haystack.includes(` ${word} `)))
                score += WORD_START;
            if (!name.includes(phrase))
                score += ONLY_KEYWORD;
            matches.push({result, score});
        }
        // The sort is stable, so the table's own order decides the rest.
        matches.sort((a, b) => a.score - b.score);
        return matches.slice(0, limit).map(({result}) => result);
    }
}

// Hyphens and the like separate words, so that "thumbs-up" finds "thumbs up".
function splitWords(text) {
    return fold(text).split(/[\s:,.“”()-]+/).filter(word => word);
}
