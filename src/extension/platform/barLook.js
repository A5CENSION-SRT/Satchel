// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

Gio._promisify(Shell.Screenshot.prototype, 'pick_color');

// Where to look at a see-through bar, in pixels from the clock.
const SAMPLE_OFFSETS = [-300, -100, 100, 300];
// Luminance limits that keep light or dark text readable.
const MAX_DARK = 0.14;
const MIN_LIGHT = 0.5;
const SHADE_STEP = 0.95;
const FADE_STEP = 0.9;

export function isBarSeeThrough() {
    return Main.panel.get_theme_node().get_background_color().alpha < 255;
}

// The background for the shelf, so that it looks like a part of the top bar:
// {color, dark}, a CSS colour and whether it is meant for light text.
export async function getBarLook(monitor) {
    const node = Main.panel.get_theme_node();
    const dark = getLuminance(toRgb(node.get_foreground_color())) > 0.5;
    const themeColor = node.get_background_color();
    const rgb = isBarSeeThrough()
        ? await pickReadableColor(monitor, dark) ?? toRgb(themeColor)
        : toRgb(themeColor);
    return {color: `rgb(${makeReadable(rgb, dark).map(Math.round).join()})`, dark};
}

// A see-through bar can have many colours; the best one for text wins.
async function pickReadableColor(monitor, dark) {
    const x = monitor.x + Math.round(monitor.width / 2);
    const y = monitor.y + Math.round(Main.panel.height / 2);
    try {
        const picked = await Promise.all(SAMPLE_OFFSETS.map(
            offset => new Shell.Screenshot().pick_color(x + offset, y)));
        const byLuminance = picked.map(([color]) => toRgb(color))
            .sort((a, b) => getLuminance(a) - getLuminance(b));
        return dark ? byLuminance[0] : byLuminance.at(-1);
    } catch (e) {
        console.warn(`Satchel: the colour of the top bar could not be read: ${e.message}`);
        return null;
    }
}

function makeReadable(rgb, dark) {
    while (dark ? getLuminance(rgb) > MAX_DARK : getLuminance(rgb) < MIN_LIGHT) {
        // Without fading to grey as well, a dark yellow would turn olive.
        const grey = (rgb[0] + rgb[1] + rgb[2]) / 3;
        rgb = rgb.map(value => value * FADE_STEP + grey * (1 - FADE_STEP))
            .map(value => dark ? value * SHADE_STEP : 255 - (255 - value) * SHADE_STEP);
    }
    return rgb;
}

function toRgb({red, green, blue}) {
    return [red, green, blue];
}

// From 0 to 1, as defined for web contrast.
function getLuminance(rgb) {
    const [r, g, b] = rgb.map(value => (value / 255) ** 2.2);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
