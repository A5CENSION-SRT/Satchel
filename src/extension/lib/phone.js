// SPDX-License-Identifier: GPL-3.0-or-later

const MAX_LENGTH = 40;

// Shapes that phone numbers without a country code or a leading 0 have. Anything
// else, such as an order number or a time stamp, is not taken for one.
const NATIONAL = [
    /^[2-9]\d{9}$/,                                   // 9876543210
    /^[6-9]\d{4}[ -]\d{5}$/,                          // 98765 43210
    /^[6-9]\d{3} \d{3} \d{3}$/,                       // 9876 543 210
    /^(1[ .-])?[2-9]\d{2}([ .-])\d{3}[ .-]\d{4}$/,    // 1-555-123-4567
    /^1[3-9]\d([ -])\d{4}\1\d{4}$/,                   // 138 1234 5678
];

// Dates, also with a time after them, as in "05-12-2026 1030".
const DATES = [
    /^(19|20)\d{2}[ .-]?(0[1-9]|1[0-2])[ .-]?(0[1-9]|[12]\d|3[01])/,
    /^\d{1,2}([ .-])\d{1,2}\1(19|20)\d{2}\b/,
    /^\d{1,2}([.-])\d{1,2}\1\d{2}( |$)/,
];

// The number as it is dialled, such as "+919876543210", or null when the text is
// not a phone number.
export function parsePhone(text) {
    if (text.length > MAX_LENGTH)
        return null;
    const number = text
        // Chat apps put invisible marks for the writing direction around a number.
        .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
        .replace(/[\u2010-\u2013]/g, '-')
        .replace(/[\u00a0\u2000-\u200a\u202f]/g, ' ')
        .trim();

    const link = number.match(/^tel:(\+?[\d ().-]{3,})(;\S*)?$/i);
    if (link)
        return dialled(link[1]);
    return /^[+\d(][\d +().-]*\d$/.test(number) && isPhone(number) ? dialled(number) : null;
}

function isPhone(number) {
    const digits = dialled(number).replace('+', '');
    const count = digits.length;
    const groups = number.match(/\d+/g);

    const isDecimal = /^\+?\d+\.\d+$/.test(number);
    const isAddress = /^\d{1,3}(\.\d{1,3}){3}$/.test(number);
    if (isDecimal || isAddress || DATES.some(date => date.test(number)))
        return false;

    // +44 20 7946 0958
    if (/^\(?\+[^+]*$/.test(number))
        return digits[0] !== '0' && count >= 8 && count <= 15;
    if (number.includes('+'))
        return false;
    // 0044 20 7946 0958
    if (/^00[ -]?[1-9]/.test(number))
        return groups.length > 1 && count >= 10 && count <= 17;
    // (555) 123-4567
    if (/^(1[ .-]?)?\(\d{2,5}\)[ -]?\d/.test(number))
        return count >= 9 && count <= 12;
    // 098765 43210. With 9 digits, dashes are more common in post codes.
    if (/^0[1-9]/.test(number)) {
        if (groups.length === 1)
            return count === 10 || count === 11;
        return groups.every(({length}) => length > 1) && count <= 12 &&
            count >= (/^[\d ]+$/.test(number) ? 9 : 10);
    }
    return NATIONAL.some(shape => shape.test(number));
}

function dialled(number) {
    if (!number.includes('+'))
        return number.replace(/\D/g, '');
    // The 0 in "+44 (0)20" is only for calls inside the country.
    return `+${number.replace('(0)', '').replace(/\D/g, '')}`;
}
