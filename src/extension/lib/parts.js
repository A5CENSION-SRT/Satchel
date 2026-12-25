// SPDX-License-Identifier: GPL-3.0-or-later
//
// Several clips as one paste, or as few as possible.

import Gio from 'gi://Gio';

import {pathOf} from './content.js';

function kindOf(clip, plain) {
    if (clip.kind === 'image')
        return 'image';
    return clip.kind === 'files' && !plain ? 'files' : 'text';
}

// Returns [{kind: 'text' | 'files' | 'image', text, clip}] in the order of the
// clips. Texts that follow each other are joined, one per line, and so are files.
// An app takes only one image at a time.
export function joinClips(clips, plain = false) {
    const parts = [];
    for (const clip of clips) {
        const kind = kindOf(clip, plain);
        const last = parts.at(-1);
        if (kind !== 'image' && last?.kind === kind)
            last.text = `${last.text.replace(/\n$/, '')}\n${clip.text}`;
        else
            parts.push({kind, text: clip.text, clip});
    }
    return parts;
}

// Files are kept as paths, one per line, or as an address when they have none.
export function linesToUris(text) {
    return text.split('\n').map(line => /^[a-z][a-z0-9+.-]*:\/\//i.test(line)
        ? line : Gio.File.new_for_path(line).get_uri());
}

export function urisToLines(uris) {
    return uris.map(uri => pathOf(uri) ?? uri).join('\n');
}
