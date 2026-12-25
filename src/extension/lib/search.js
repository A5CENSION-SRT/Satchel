// SPDX-License-Identifier: GPL-3.0-or-later

// Part of the list kept free for each later section, however long the first one is.
const RESERVED_SHARE = 1 / 6;

// Only the start of a long clip is searched, so that typing never stalls the Shell.
const MAX_INDEXED = 10000;

const NO_RANK = 2;

// Words that limit a search when they come first, as in "image: cat".
export const FILTERS = [
    {id: 'text', label: 'Text', icon: 'text-x-generic-symbolic'},
    {id: 'link', label: 'Links', icon: 'web-browser-symbolic'},
    {id: 'email', label: 'Email Addresses', icon: 'mail-unread-symbolic'},
    {id: 'phone', label: 'Phone Numbers', icon: 'call-start-symbolic'},
    {id: 'color', label: 'Colours', icon: 'color-select-symbolic'},
    {id: 'image', label: 'Images', icon: 'image-x-generic-symbolic'},
    {id: 'file', label: 'Files', icon: 'folder-symbolic'},
    {id: 'note', label: 'Notes', icon: 'document-edit-symbolic'},
    {id: 'pinned', label: 'Pinned', icon: 'view-pin-symbolic'},
];

// Followed by slashes, "file:" is the start of an address.
const FILTER_PREFIX = new RegExp(`^\\s*(${FILTERS.map(({id}) => id).join('|')}):(?!//)`, 'i');

// Clip -> {tag, text, foldedTag, foldedText}
const cache = new WeakMap();

function isAscii(text) {
    // eslint-disable-next-line no-control-regex
    return /^[\x00-\x7f]*$/.test(text);
}

// Lower case without accents, and with plain apostrophes.
export function fold(text) {
    const lower = text.toLowerCase();
    if (isAscii(lower))
        return lower;
    return lower.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replaceAll('’', "'");
}

// Two Quill names are the same when these are.
export function foldName(tag) {
    return fold(tag.trim());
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

// Splits a query into the filters it starts with and its folded words.
function parseQuery(query) {
    const filters = [];
    for (let match = query.match(FILTER_PREFIX); match; match = query.match(FILTER_PREFIX)) {
        filters.push(match[1].toLowerCase());
        query = query.slice(match[0].length);
    }
    return {filters, words: fold(query).split(/\s+/).filter(word => word)};
}

// "text: link:" finds both kinds; "link: pinned:" finds only pinned links.
function applyFilters(clips, filters) {
    const kinds = filters.filter(id => id !== 'note' && id !== 'pinned')
        .map(id => id === 'file' ? 'files' : id);
    return clips.filter(clip =>
        (kinds.length === 0 || kinds.includes(clip.kind)) &&
        (!filters.includes('note') || clip.note) &&
        (!filters.includes('pinned') || clip.pinned));
}

// The parts of a text to highlight, as [start, end] pairs of string indices.
export function findMatches(text, query) {
    const {words} = parseQuery(query);
    const source = text.slice(0, MAX_INDEXED);
    const folded = fold(source);

    const found = [];
    for (const word of words) {
        for (let at = folded.indexOf(word); at >= 0; at = folded.indexOf(word, at + word.length))
            found.push([at, at + word.length]);
    }
    if (found.length === 0)
        return [];

    const original = isAscii(source) ? null : originalIndices(source);
    const matches = [];
    for (const [from, to] of found.sort((a, b) => a[0] - b[0])) {
        const start = original ? original[from] : from;
        let next = to;
        // Highlight a whole character when only part of its folded form matches.
        while (original && original[next] === original[to - 1])
            next++;
        const end = original ? original[next] : to;

        const last = matches.at(-1);
        if (last && start <= last[1])
            last[1] = Math.max(last[1], end);
        else
            matches.push([start, end]);
    }
    return matches;
}

// Where the character behind each index of the folded text starts in the original,
// followed by the end of the text.
function originalIndices(source) {
    const indices = [];
    let start = 0;
    for (const char of source) {
        const {length} = char < '\x80' ? char : fold(char);
        for (let i = 0; i < length; i++)
            indices.push(start);
        start += char.length;
    }
    return [...indices, start];
}

// Done ahead of time, this makes the first search as quick as the others.
export function buildIndex(clips) {
    clips.forEach(indexed);
}

// tabs lists the sections that may show up when scope is 'all'.
export function search({
    query, scope, first, clips, emoji, limit = 60, tabs = ['clipboard', 'quill', 'emoji'],
}) {
    const {filters, words} = parseQuery(query);
    const isFiltered = filters.length > 0;
    if (isFiltered)
        clips = applyFilters(clips, filters);

    const isBrowsing = words.length === 0 && !isFiltered;
    let order = [scope];
    if (scope === 'all') {
        order = first === 'quill'
            ? ['quill', 'emoji', 'clipboard'] : ['clipboard', 'quill', 'emoji'];
        order = order.filter(name => tabs.includes(name));
        // Without a query, only show what the shortcut was meant to open. Quill
        // entries come after the clips, so that they are not in the way.
        if (isBrowsing) {
            const shown = {quill: ['quill', 'emoji'], clipboard: ['clipboard', 'quill']};
            order = order.filter(name => (shown[order[0]] ?? [order[0]]).includes(name));
        }
    } else if (scope === 'clipboard' && !isBrowsing && tabs.includes('quill')) {
        order = ['clipboard', 'quill'];
    }
    // A tagged clip belongs to Quill, and is a clip only when that tab is off.
    const untagged = tabs.includes('quill') ? clips.filter(clip => !clip.tag) : clips;

    const sections = {
        clipboard: () => rankClips(untagged, 'clip', words),
        quill: () => rankClips(clips.filter(clip => clip.tag), 'quill', words),
        emoji: () => isFiltered ? [] : emoji.search(query, limit).map(item => (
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
    // Opening the popup must not wait for the index.
    if (words.length === 0)
        return clips.map(clip => ({rank: NO_RANK, result: {type, clip}}));

    const phrase = words.join(' ');
    const matches = [];
    for (const clip of clips) {
        const {foldedTag, foldedText} = indexed(clip);
        if (!words.every(word => foldedTag.includes(word) || foldedText.includes(word)))
            continue;
        let rank = NO_RANK;
        if (foldedTag === phrase)
            rank = 0;
        else if (foldedTag.startsWith(phrase))
            rank = 1;
        matches.push({rank, result: {type, clip}});
    }
    return matches.sort((a, b) => a.rank - b.rank);
}
