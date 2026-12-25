// SPDX-License-Identifier: GPL-3.0-or-later

import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {findMatches} from '../lib/search.js';

// Secondary text is dimmed by opacity, which suits every theme's text colour.
export const DIM_OPACITY = 170;

// Shows the text with the parts that match the query in bold and underlined,
// which stands out in every theme.
export function setHighlightedText(label, text, query) {
    const matches = query ? findMatches(text, query) : [];
    if (matches.length === 0) {
        // Setting the property would keep the old marks when the text is the same.
        label.clutter_text.set_text(text);
        return;
    }

    let markup = '';
    let position = 0;
    for (const [start, end] of matches) {
        markup += GLib.markup_escape_text(text.slice(position, start), -1);
        markup += `<b><u>${GLib.markup_escape_text(text.slice(start, end), -1)}</u></b>`;
        position = end;
    }
    label.clutter_text.set_markup(markup + GLib.markup_escape_text(text.slice(position), -1));
}

// A label on one line, shortened when there is no room.
export function createLabel(text, styleClass = '', query = '') {
    const label = new St.Label({style_class: styleClass});
    label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    setHighlightedText(label, text, query);
    return label;
}

export function createDimLabel(text, styleClass, query) {
    const label = createLabel(text, styleClass, query);
    label.opacity = DIM_OPACITY;
    return label;
}

// The name above a field of a form.
export function createFieldName(text) {
    return createDimLabel(text, 'satchel-field-name');
}
