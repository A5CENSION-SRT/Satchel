// SPDX-License-Identifier: GPL-3.0-or-later

const ANCHOR_GAP = 6;

// Finds the place for the popup and the card beside it, in stage
// coordinates. `area` is the part of the screen to stay in, `minWidth` the
// least width of the card. Without a card, `card` is null.
export function placePopup({anchor, area, width, height, centred, card}) {
    const right = area.x + area.width;
    const bottom = area.y + area.height;

    let x = anchor.x;
    let y = anchor.y + anchor.height + ANCHOR_GAP;
    if (centred) {
        x = area.x + (area.width - width) / 2;
        y = area.y + (area.height - height) / 2;
    } else if (y + height > bottom) {
        const above = anchor.y - ANCHOR_GAP - height;
        y = above >= area.y ? above : bottom - height;
    }
    x = Math.max(area.x, Math.min(x, right - width));

    let onLeft = false;
    let cardWidth = 0;
    if (card) {
        onLeft = x - area.x > right - x - width;
        const room = (onLeft ? x - area.x : right - x - width) - card.gap;
        const most = Math.min(card.width, area.width - width - card.gap);
        cardWidth = Math.min(Math.max(room, card.minWidth), most);
        // Where the card does not fit, the popup makes room for it.
        const missing = Math.max(0, cardWidth - room);
        x += onLeft ? missing : -missing;
        if (cardWidth < card.minWidth)
            cardWidth = 0;
    }
    return {
        x: Math.round(x),
        y: Math.round(Math.max(area.y, y)),
        cardWidth: Math.floor(cardWidth),
        onLeft,
    };
}
