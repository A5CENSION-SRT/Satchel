#!/usr/bin/python3
# SPDX-License-Identifier: GPL-3.0-or-later
#
# GTK window for the shelf and screen text tests.
#   source: a drag source for each KIND given as argument, in a row
#   target: prints the URIs dropped on it
#   text:   shows the given text, for reading it from the screen

import sys

import gi
gi.require_version('Gdk', '4.0')
gi.require_version('Gtk', '4.0')
from gi.repository import Gdk, Gio, GLib, Gtk

mode, *args = sys.argv[1:]


def say(*values):
    print('CLIENT', *values, flush=True)


def provider(kind):
    if kind.startswith('image:'):
        data = GLib.Bytes.new(open(kind[6:], 'rb').read())
        return Gdk.ContentProvider.new_union([
            Gdk.ContentProvider.new_for_bytes('image/png', data),
            Gdk.ContentProvider.new_for_bytes('text/uri-list', GLib.Bytes.new(b'https://example.org/a.png\r\n')),
        ])
    if kind.startswith('uri-list:'):
        return Gdk.ContentProvider.new_for_bytes('text/uri-list', GLib.Bytes.new(kind[9:].encode() + b'\r\n'))
    if kind.startswith('text:'):
        return Gdk.ContentProvider.new_for_value(kind[5:])
    files = [Gio.File.new_for_uri(uri) for uri in kind.split(',')]
    return Gdk.ContentProvider.new_for_value(Gdk.FileList.new_from_list(files))


def drag_label(kind):
    label = Gtk.Label(label='Drag', hexpand=True, vexpand=True)
    source = Gtk.DragSource(actions=Gdk.DragAction.COPY | Gdk.DragAction.MOVE)
    source.connect('prepare', lambda *_: provider(kind))
    source.connect('drag-end', lambda *_: say('drag-end'))
    label.add_controller(source)
    return label


def drop_label():
    label = Gtk.Label(label='Drop here', hexpand=True, vexpand=True)
    target = Gtk.DropTarget.new(Gdk.FileList, Gdk.DragAction.COPY | Gdk.DragAction.MOVE)

    def drop(_target, value, _x, _y):
        say('dropped', *[file.get_uri() for file in value.get_files()])
        window = label.get_root()
        window.set_title(f'target {len(value.get_files())}')
        return True
    target.connect('drop', drop)
    label.add_controller(target)
    return label


def activate(app):
    window = Gtk.ApplicationWindow(application=app, title=mode, default_width=600, default_height=240)
    if mode == 'source':
        box = Gtk.Box(homogeneous=True)
        for kind in args:
            box.append(drag_label(kind))
        window.set_child(box)
    elif mode == 'target':
        window.set_child(drop_label())
    else:
        window.set_child(Gtk.Label(label=args[0]))
    window.present()


app = Gtk.Application(application_id=f'org.example.{mode}', flags=Gio.ApplicationFlags.NON_UNIQUE)
app.connect('activate', activate)
app.run([])
