#!/usr/bin/python3
# SPDX-License-Identifier: GPL-3.0-or-later
#
# Copies large texts and 4K images when function keys are pressed, and prints
# the checksum of what is copied, pasted or read back.

import hashlib
import os

import gi
gi.require_version('Gdk', '4.0')
gi.require_version('Gtk', '4.0')
from gi.repository import Gdk, GdkPixbuf, Gio, GLib, Gtk

TEXT = 'text/plain;charset=utf-8'
PNG = 'image/png'
WORDS = ('satchel', 'नमस्ते', 'keeps', 'every', '😀', 'copied', 'word', 'exactly', 'as', 'é')


def words(count, per_line=0):
    chosen = [f'{WORDS[i % len(WORDS)]}{i}' for i in range(count)]
    if not per_line:
        return ' '.join(chosen)
    return '\n'.join(' '.join(chosen[i:i + per_line]) for i in range(0, count, per_line))


# A 4K picture. More levels of noise make a larger file.
def picture(levels):
    width, height = 3840, 2160
    noise = bytes((120 + i % levels) % 256 for i in range(256))
    pixels = GLib.Bytes.new(os.urandom(width * height * 3).translate(noise))
    pixbuf = GdkPixbuf.Pixbuf.new_from_bytes(
        pixels, GdkPixbuf.Colorspace.RGB, False, 8, width, height, width * 3)
    return pixbuf.save_to_bufferv('png', ['compression'], ['1'])[1]


COPIES = {
    'F1': (TEXT, words(10_000).encode()),
    'F2': (TEXT, words(10_000, 12).encode()),
    'F3': (TEXT, words(120_000, 12).encode()),
    'F4': (PNG, picture(2)),
    'F5': (PNG, picture(16)),
    'F6': (PNG, picture(256)),
}


def say(*args):
    print('CLIENT', *args, flush=True)


def digest(data):
    return f'{len(data)} {hashlib.sha256(data).hexdigest()}'


def read_image(clipboard):
    def on_read(_clipboard, result):
        stream, _mime = clipboard.read_finish(result)
        output = Gio.MemoryOutputStream.new_resizable()
        output.splice_async(
            stream, Gio.OutputStreamSpliceFlags.CLOSE_TARGET, GLib.PRIORITY_DEFAULT, None, on_spliced)

    def on_spliced(output, result):
        output.splice_finish(result)
        say('image', digest(output.steal_as_bytes().get_data()))

    clipboard.read_async([PNG], GLib.PRIORITY_DEFAULT, None, on_read)


def on_activate(app):
    window = Gtk.ApplicationWindow(
        application=app, title='stress', default_width=500, default_height=400)
    view = Gtk.TextView()
    buffer = view.get_buffer()
    clipboard = window.get_clipboard()

    def on_key(_controller, keyval, _keycode, _state):
        name = Gdk.keyval_name(keyval)
        if name in COPIES:
            mime, data = COPIES[name]
            clipboard.set_content(Gdk.ContentProvider.new_for_bytes(mime, GLib.Bytes.new(data)))
        elif name == 'F9':
            buffer.set_text('')
        elif name == 'F10':
            say('text', digest(buffer.props.text.encode()))
        elif name == 'F11':
            read_image(clipboard)
        else:
            return False
        return True

    keys = Gtk.EventControllerKey(propagation_phase=Gtk.PropagationPhase.CAPTURE)
    keys.connect('key-pressed', on_key)
    view.add_controller(keys)
    window.set_child(Gtk.ScrolledWindow(child=view))
    for name, (_mime, data) in COPIES.items():
        say('copy', name, digest(data))
    window.present()
    view.grab_focus()


app = Gtk.Application(application_id='t.t.stress')
app.connect('activate', on_activate)
app.run([])
