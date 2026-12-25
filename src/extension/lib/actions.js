// SPDX-License-Identifier: GPL-3.0-or-later

import {parsePhone} from './phone.js';

// Trying every action on a longer text is slow enough to notice.
const MAX_LENGTH = 50000;

// run(text, kind) returns null when the action does not apply.
const ACTIONS = [
    {
        id: 'open-link',
        label: 'Open Link',
        icon: 'web-browser-symbolic',
        run: (text, kind) => kind === 'link' ? {uri: text.trim()} : null,
    },
    {
        id: 'write-email',
        label: 'Write Email',
        icon: 'mail-send-symbolic',
        run: (text, kind) => kind === 'email'
            ? {uri: `mailto:${text.trim().replace(/^mailto:/i, '')}`} : null,
    },
    {
        id: 'call-number',
        label: 'Call Number',
        icon: 'call-start-symbolic',
        run: (text, kind) => kind === 'phone' ? {uri: `tel:${parsePhone(text)}`} : null,
    },
    {
        id: 'copy-number',
        label: 'Copy Number without Spaces',
        icon: 'edit-copy-symbolic',
        run: (text, kind) => {
            const number = kind === 'phone' ? changed(text, parsePhone(text)) : null;
            return number && {...number, copyOnly: true};
        },
    },
    {
        id: 'format-json',
        label: 'Format JSON',
        icon: 'format-indent-more-symbolic',
        run: text => changed(text, formatJson(text)),
    },
    {
        id: 'uppercase',
        label: 'UPPER CASE',
        icon: 'format-text-plaintext-symbolic',
        run: text => changed(text, text.toUpperCase()),
    },
    {
        id: 'lowercase',
        label: 'lower case',
        icon: 'format-text-plaintext-symbolic',
        run: text => changed(text, text.toLowerCase()),
    },
    {
        id: 'title-case',
        label: 'Title Case',
        icon: 'format-text-plaintext-symbolic',
        run: text => changed(text, text.replace(/\p{L}[\p{L}\p{M}'’]*/gu,
            word => {
                const [first] = word;
                return first.toUpperCase() + word.slice(first.length).toLowerCase();
            })),
    },
    {
        id: 'trim',
        label: 'Trim Whitespace',
        icon: 'edit-clear-symbolic',
        run: text => changed(text, text.trim()),
    },
];

export function actionsFor(clip) {
    return ACTIONS
        .filter(({id}) => applyAction(id, clip) !== null)
        .map(({id, label, icon}) => ({id, label, icon}));
}

export function applyAction(id, clip) {
    if (clip.kind === 'image' || clip.kind === 'files' || clip.text.length > MAX_LENGTH)
        return null;
    return ACTIONS.find(action => action.id === id)?.run(clip.text, clip.kind) ?? null;
}

function changed(text, result) {
    return result === null || result === text ? null : {text: result};
}

function formatJson(text) {
    if (!/^\s*[{[]/.test(text))
        return null;
    try {
        // Numbers keep their source text: long IDs do not fit a JS number.
        const value = JSON.parse(text, (_key, item, {source}) =>
            typeof item === 'number' ? JSON.rawJSON(source) : item);
        return JSON.stringify(value, null, 2);
    } catch {
        return null;
    }
}

// Parses #hex, rgb() and hsl(). Always returns rgba(), since the Shell's CSS
// parser knows fewer notations than web browsers.
export function parseColor(text) {
    const color = text.trim().toLowerCase();

    const hex = color.match(/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/)?.[1];
    if (hex) {
        const digits = hex.length < 6 ? hex.replace(/./g, '$&$&') : hex;
        const [r, g, b, a = 255] = digits.match(/../g).map(pair => parseInt(pair, 16));
        return rgba(r, g, b, a / 255);
    }

    const match = color.match(/^(rgb|hsl)a?\(([^()]+)\)$/);
    if (!match)
        return null;
    const parts = match[2].split(/[\s,/]+/).filter(part => part);
    if (parts.length < 3 || parts.length > 4 ||
        !parts.every(part => /^[+-]?(\d+\.?\d*|\.\d+)(%|deg)?$/.test(part)))
        return null;

    const alpha = parts.length === 4 ? fraction(parts[3], 1) : 1;
    if (match[1] === 'rgb')
        return rgba(...parts.slice(0, 3).map(part => fraction(part, 255) * 255), alpha);
    return rgba(...hslToRgb(parseFloat(parts[0]), fraction(parts[1], 100),
        fraction(parts[2], 100)), alpha);
}

function fraction(part, max) {
    const value = parseFloat(part) / (part.endsWith('%') ? 100 : max);
    return Math.min(Math.max(value, 0), 1);
}

// The conversion given in the CSS Color specification.
function hslToRgb(hue, saturation, lightness) {
    const channel = offset => {
        const position = ((offset + hue / 30) % 12 + 12) % 12;
        const amplitude = saturation * Math.min(lightness, 1 - lightness);
        return 255 * (lightness - amplitude *
            Math.max(-1, Math.min(position - 3, 9 - position, 1)));
    };
    return [channel(0), channel(8), channel(4)];
}

function rgba(r, g, b, a) {
    return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${Number(a.toFixed(3))})`;
}
