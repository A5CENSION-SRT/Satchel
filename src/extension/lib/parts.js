// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';

import {pathOf} from './content.js';

function kindOf(clip, isPlain) {
    if (clip.kind === 'image')
        return 'image';
    return clip.kind === 'files' && !isPlain ? 'files' : 'text';
}

// Returns [{kind: 'text' | 'files' | 'image', text, clip}]. Neighbours are joined, except
// for images, of which an app takes only one at a time.
export function joinClips(clips, isPlain = false) {
    const parts = [];
    for (const clip of clips) {
        const kind = kindOf(clip, isPlain);
        const last = parts.at(-1);
        if (kind !== 'image' && last?.kind === kind)
            last.text = `${last.text.replace(/\n$/, '')}\n${clip.text}`;
        else
            parts.push({kind, text: clip.text, clip});
    }
    return parts;
}

// Files are kept as paths, or as addresses when they have none.
export function linesToUris(text) {
    return text.split('\n').map(line => /^[a-z][a-z0-9+.-]*:\/\//i.test(line)
        ? line : Gio.File.new_for_path(line).get_uri());
}

export function urisToLines(uris) {
    return uris.map(uri => pathOf(uri) ?? uri).join('\n');
}
