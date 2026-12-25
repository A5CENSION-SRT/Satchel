// SPDX-License-Identifier: GPL-3.0-or-later

import Clutter from 'gi://Clutter';

// How everything in the popup moves, for ease(). That function respects the
// animations setting, and continues from where an unfinished movement is.
export const SOFTLY = {
    duration: 120,
    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
};
