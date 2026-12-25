// SPDX-License-Identifier: GPL-3.0-or-later

// Part of the list kept free for each later section, however long the first one is.
const RESERVED_SHARE = 1 / 6;

// Only the start of a long clip is searched, so that typing never stalls the Shell.
const MAX_INDEXED = 10000;

const NO_RANK = 2;

// Clip -> {tag, text, foldedTag, foldedText}
const cache = new WeakMap();

// Lower case without accents, and with plain apostrophes.
export function fold(text) {
    const lower = text.toLowerCase();
    // eslint-disable-next-line no-control-regex
    if (/^[\x00-\x7f]*$/.test(lower))
        return lower;
    return lower.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replaceAll('’', "'");
}

function indexed(clip) {
    let entry = cache.get(clip);
    // The store edits clips in place.
    if (!entry || entry.tag !== clip.tag || entry.text !== clip.text) {
        entry = {
            tag: clip.tag,
            text: clip.text,
            foldedTag: fold(clip.tag),
            foldedText: fold(clip.text.slice(0, MAX_INDEXED)),
        };
        cache.set(clip, entry);
    }
    return entry;
}

// tabs lists the sections that may show up when scope is 'all'.
export function search({
    query, scope, first, clips, emoji, limit = 60, tabs = ['clipboard', 'quill', 'emoji'],
}) {
    const words = fold(query).split(/\s+/).filter(word => word);
    let order = [scope];
    if (scope === 'all') {
        order = first === 'quill'
            ? ['quill', 'emoji', 'clipboard'] : ['clipboard', 'quill', 'emoji'];
        order = order.filter(name => tabs.includes(name));
        // Without a query, only show what the shortcut was meant to open.
        if (words.length === 0)
            order = order[0] === 'quill' ? order.filter(name => name !== 'clipboard') : [order[0]];
    }
    // A tagged clip is listed once, as Quill, when both are shown.
    const untagged = order.includes('quill') ? clips.filter(clip => !clip.tag) : clips;

    const sections = {
        clipboard: () => rankClips(untagged, 'clip', words),
        quill: () => rankClips(clips.filter(clip => clip.tag), 'quill', words),
        emoji: () => emoji.search(query, limit).map(item => (
            {rank: NO_RANK, result: {type: 'emoji', emoji: item}})),
    };

    const found = order.map(name => sections[name]());
    const share = Math.floor(limit * RESERVED_SHARE);
    const results = [];
    found.forEach((matches, i) => {
        const reserved = found.slice(i + 1)
            .reduce((sum, later) => sum + Math.min(later.length, share), 0);
        results.push(...matches.slice(0, Math.max(limit - results.length - reserved, 0)));
    });

    // Tag matches go above everything else; the stable sort keeps the sections.
    return results.sort((a, b) => a.rank - b.rank).map(({result}) => result);
}

// Best matches first: 0 is the exact tag, 1 the start of the tag, NO_RANK the rest.
function rankClips(clips, type, words) {
    const phrase = words.join(' ');
    const matches = [];
    for (const clip of clips) {
        const {foldedTag, foldedText} = indexed(clip);
        if (!words.every(word => foldedTag.includes(word) || foldedText.includes(word)))
            continue;
        let rank = NO_RANK;
        if (phrase && foldedTag === phrase)
            rank = 0;
        else if (phrase && foldedTag.startsWith(phrase))
            rank = 1;
        matches.push({rank, result: {type, clip}});
    }
    return matches.sort((a, b) => a.rank - b.rank);
}
