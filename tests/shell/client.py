#!/usr/bin/python3
# SPDX-License-Identifier: GPL-3.0-or-later
#
# Small GTK window for the Shell tests. Prints what it receives.
#
#   editor     a text view and a file drag source
#   terminal   a text view that says it is a terminal
#   password   a password entry
#   drop       a file drop target
#   clipboard  copies and reads the clipboard when function keys are pressed,
#              see COPIES and on_clipboard_key()

import os
import sys

import gi
gi.require_version('Gdk', '4.0')
gi.require_version('Gtk', '4.0')
from gi.repository import Gdk, Gio, GLib, Gtk

TEXT = 'text/plain;charset=utf-8'
SECRET = 'x-kde-passwordManagerHint'

# Key name: formats to put on the clipboard.
COPIES = {
    'F1': {TEXT: b'rich clip', 'text/html': b'<b>rich clip</b>'},
    # GTK offers this mark but delivers it empty, as its name has no slash.
    'F2': {TEXT: b'a password', SECRET: b'secret'},
    'F3': {'image/png': b'not really a png', 'image/bmp': b'nor a bmp'},
    'F4': {TEXT: b'x' * 200_000},
    'F5': {
        TEXT: b'/tmp/a b',
        'text/uri-list': b'file:///tmp/a%20b\r\nfile:///tmp/c\r\n',
        'x-special/gnome-copied-files': b'copy\nfile:///tmp/a%20b\nfile:///tmp/c',
    },
}


def say(*args):
    print('CLIENT', *args, flush=True)


def report_keys(widget, callback=None):
    def on_key(_controller, keyval, _keycode, state):
        name = Gdk.keyval_name(keyval)
        say('key', name, int(state))
        if callback:
            callback(name)
        return False

    keys = Gtk.EventControllerKey(propagation_phase=Gtk.PropagationPhase.CAPTURE)
    keys.connect('key-pressed', on_key)
    widget.add_controller(keys)


def create_text_view(purpose):
    view = Gtk.TextView(vexpand=True, input_purpose=purpose)
    view.get_buffer().connect('changed', lambda buffer: say('text', repr(buffer.props.text)))
    report_keys(view)
    return view


def create_drag_source():
    label = Gtk.Label(label='DRAG ME', height_request=100)
    files = Gdk.FileList.new_from_list([Gio.File.new_for_path('/etc/hostname')])
    source = Gtk.DragSource(actions=Gdk.DragAction.COPY)
    source.connect('prepare', lambda *_args: Gdk.ContentProvider.new_for_value(files))
    source.connect('drag-begin', lambda *_args: say('drag-begin'))
    source.connect('drag-end', lambda *_args: say('drag-end'))
    label.add_controller(source)
    return label


def create_editor(window):
    box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
    view = create_text_view(Gtk.InputPurpose.FREE_FORM)
    box.append(create_drag_source())
    box.append(view)
    window.set_child(box)
    view.grab_focus()


def create_terminal(window):
    view = create_text_view(Gtk.InputPurpose.TERMINAL)
    window.set_child(view)
    view.grab_focus()


def create_password(window):
    entry = Gtk.PasswordEntry(valign=Gtk.Align.START)
    entry.connect('changed', lambda _entry: say('text', repr(entry.get_text())))
    report_keys(entry)
    window.set_child(entry)
    entry.grab_focus()


def create_drop(window):
    def on_enter(*_args):
        say('shelf-enter')
        return Gdk.DragAction.COPY

    def on_drop(_target, files, _x, _y):
        say('shelf-drop', [file.get_path() for file in files.get_files()])
        return True

    label = Gtk.Label(label='SHELF')
    target = Gtk.DropTarget.new(Gdk.FileList, Gdk.DragAction.COPY)
    target.connect('enter', on_enter)
    target.connect('drop', on_drop)
    window.set_decorated(False)
    window.set_default_size(400, 100)
    window.set_child(label)
    window.add_controller(target)


def create_clipboard(window):
    clipboard = window.get_clipboard()

    def on_read(_clipboard, result, mime):
        try:
            stream, _mime = clipboard.read_finish(result)
            stream.read_bytes_async(1_000_000, GLib.PRIORITY_DEFAULT, None, on_bytes, mime)
        except GLib.Error as error:
            say('read', mime, 'failed', error.message)

    def on_bytes(stream, result, mime):
        say('read', mime, stream.read_bytes_finish(result).get_data())

    def on_clipboard_key(name):
        if name in COPIES:
            clipboard.set_content(Gdk.ContentProvider.new_union([
                Gdk.ContentProvider.new_for_bytes(mime, GLib.Bytes.new(data))
                for mime, data in COPIES[name].items()]))
        elif name == 'F11':
            mimes = clipboard.get_formats().get_mime_types() or []
            say('offered', ' '.join(sorted(mimes)))
            for mime in mimes:
                clipboard.read_async([mime], GLib.PRIORITY_DEFAULT, None, on_read, mime)
        elif name == 'F12':
            # Leave without GTK's own clean-up, like an app that is killed.
            os._exit(0)

    view = Gtk.TextView()
    report_keys(view, on_clipboard_key)
    window.set_child(view)
    view.grab_focus()


MODES = {
    'editor': create_editor,
    'terminal': create_terminal,
    'password': create_password,
    'drop': create_drop,
    'clipboard': create_clipboard,
}


def on_activate(app, mode):
    window = Gtk.ApplicationWindow(
        application=app, title=mode, default_width=400, default_height=300)
    MODES[mode](window)
    window.present()


def main():
    mode = sys.argv[1]
    app = Gtk.Application(
        application_id=f't.t.{mode}', flags=Gio.ApplicationFlags.NON_UNIQUE)
    app.connect('activate', on_activate, mode)
    app.run([])


main()
