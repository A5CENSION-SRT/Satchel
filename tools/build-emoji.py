#!/usr/bin/python3
# SPDX-License-Identifier: GPL-3.0-or-later
#
# Write src/extension/emoji.json from the emoji table in the installed GTK 4.
# usage: build-emoji.py OUTPUT
#
# The data is GTK's English emoji table, the one behind GTK's own emoji chooser:
# resource /org/gtk/libgtk/emoji/en.data in libgtk-4.so.1. GTK is distributed
# under the LGPL, version 2.1 or later (https://gitlab.gnome.org/GNOME/gtk).

import ctypes
import json
import subprocess
import sys
from pathlib import Path

from gi.repository import GLib

RESOURCE = '/org/gtk/libgtk/emoji/en.data'
SKIN_TONES = range(0x1F3FB, 0x1F400)
EMOJI_STYLE = 0xFE0F
COMPONENTS = 2  # Hair styles, which are only parts of other emoji.


def load_table():
    # Let the dynamic linker find the library, then read the path it chose.
    ctypes.CDLL('libgtk-4.so.1')
    maps = Path('/proc/self/maps').read_text(encoding='utf-8')
    library = next(line.split(maxsplit=5)[5] for line in maps.splitlines()
                   if 'libgtk-4.so' in line)
    data = subprocess.run(['gresource', 'extract', library, RESOURCE],
                          check=True, capture_output=True).stdout
    return GLib.Variant.new_from_bytes(
        GLib.VariantType('a(aussasasu)'), GLib.Bytes.new(data), False).unpack()


def without_skin_tone(codes, text_style):
    """Drop skin tones, and the 0 that marks where one would go.

    Characters in text_style are drawn as plain text symbols unless a skin tone
    or the emoji style selector follows, so they get the selector instead.
    """
    result = []
    for code in codes:
        if code != 0 and code not in SKIN_TONES:
            result.append(code)
        elif result[-1] in text_style:
            result.append(EMOJI_STYLE)
    return ''.join(map(chr, result))


table = load_table()
# GTK uses the 0 mark only after characters that need the style selector.
text_style = {codes[codes.index(0) - 1] for codes, *_ in table if 0 in codes}

lines = []
for codes, _, name, _, keywords, group in table:
    if group != COMPONENTS:
        entry = {'c': without_skin_tone(codes, text_style), 'n': name,
                 'k': keywords, 'g': group}
        lines.append(json.dumps(entry, ensure_ascii=False, separators=(',', ':')))

with open(sys.argv[1], 'w', encoding='utf-8') as output:
    output.write('[\n' + ',\n'.join(lines) + '\n]\n')
