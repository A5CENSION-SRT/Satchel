#!/usr/bin/env -S gjs -m
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Scales the PNG on stdin to the given width and height and writes it to
// stdout. GdkPixbuf's "async" loader decodes and scales on the main thread, so
// screenText.js runs this as a process to keep the Shell responsive.

import GdkPixbuf from 'gi://GdkPixbuf';
import GioUnix from 'gi://GioUnix';

const [width, height] = ARGV.map(Number);
const pixbuf = GdkPixbuf.Pixbuf.new_from_stream_at_scale(
    new GioUnix.InputStream({fd: 0}), width, height, false, null);
pixbuf.save_to_streamv(new GioUnix.OutputStream({fd: 1}), 'png', ['compression'], ['1'], null);
