#!/usr/bin/env -S gjs -m
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Scales the PNG on stdin and writes it to stdout. Even GdkPixbuf's async loader
// decodes on the main thread, so this runs in a process of its own.

import GdkPixbuf from 'gi://GdkPixbuf';
import GioUnix from 'gi://GioUnix';

const [width, height] = ARGV.map(Number);
const pixbuf = GdkPixbuf.Pixbuf.new_from_stream_at_scale(
    new GioUnix.InputStream({fd: 0}), width, height, false, null);
pixbuf.save_to_streamv(new GioUnix.OutputStream({fd: 1}), 'png', ['compression'], ['1'], null);
