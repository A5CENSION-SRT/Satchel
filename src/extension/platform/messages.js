// SPDX-License-Identifier: GPL-3.0-or-later
//
// Notifications under Satchel's own name and logo.

import Gio from 'gi://Gio';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

// The Shell destroys a source with its last notification.
let source = null;

function getSource() {
    if (!source) {
        const folder = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
        source = new MessageTray.Source({
            title: 'Satchel',
            icon: new Gio.FileIcon({file: folder.get_child('satchel.svg')}),
        });
        source.connect('destroy', () => (source = null));
        Main.messageTray.add(source);
    }
    return source;
}

// A message that stays in the list, to which actions can be added. It appears
// with show().
export function createMessage(title, body) {
    return new MessageTray.Notification({source: getSource(), title, body});
}

export function show(message) {
    message.source.addNotification(message);
}

// A message that goes away by itself.
export function tell(title, body = null) {
    const message = createMessage(title, body);
    message.isTransient = true;
    show(message);
}

export function clearMessages() {
    source?.destroy();
}
