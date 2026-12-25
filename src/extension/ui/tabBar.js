// SPDX-License-Identifier: GPL-3.0-or-later

import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

function setSelected(button, selected) {
    if (selected)
        button.add_style_pseudo_class('selected');
    else
        button.remove_style_pseudo_class('selected');
}

// The tabs, and below them the emoji groups.
export class TabBar {
    constructor({emojiIndex, onScope, onGroup}) {
        this._emojiIndex = emojiIndex;
        this._onScope = onScope;
        this._onGroup = onGroup;
        this._names = {
            clipboard: _('Clipboard'),
            quill: _('Quill'),
            emoji: _('Emoji'),
        };
        this._buttons = new Map();
        this._groupButtons = new Map();

        this.tabs = new St.Widget({
            style_class: 'satchel-tabs',
            layout_manager: new Clutter.BoxLayout({homogeneous: true}),
            accessible_role: Atk.Role.PAGE_TAB_LIST,
        });
        this.groups = new St.BoxLayout({style_class: 'satchel-groups', visible: false});
    }

    get scopes() {
        return [...this._buttons.keys()];
    }

    // At least one tab stays on, whatever the settings contain.
    setScopes(scopes) {
        const known = scopes.filter(scope => scope in this._names);
        this.tabs.destroy_all_children();
        this._buttons.clear();
        for (const scope of known.length > 0 ? known : Object.keys(this._names)) {
            const button = new St.Button({
                style_class: 'satchel-button',
                label: this._names[scope],
                x_expand: true,
                accessible_role: Atk.Role.PAGE_TAB,
            });
            button.connect('clicked', () => this._onScope(scope));
            this.tabs.add_child(button);
            this._buttons.set(scope, button);
        }
    }

    // The opened tab only comes first in the results, and is shown in grey. A
    // tab the search is limited to is shown in the accent colour.
    sync({visible, scope, opened, showGroups, group}) {
        this.tabs.visible = visible;
        for (const [name, button] of this._buttons) {
            button.checked = name === scope;
            setSelected(button, scope === 'all' && name === opened);
        }

        if (showGroups && this._groupButtons.size === 0)
            this._createGroups();
        this.groups.visible = showGroups;
        for (const [id, button] of this._groupButtons)
            setSelected(button, id === group);
    }

    // The group before or after the given one. null stands for all emoji.
    groupBeside(group, step) {
        const ids = [...this._groupButtons.keys()];
        return ids[(ids.indexOf(group) + step + ids.length) % ids.length];
    }

    _createGroups() {
        const all = {id: null, name: _('All emoji'), icon: 'emoji-recent-symbolic'};
        for (const {id, name, icon} of [all, ...this._emojiIndex.groups]) {
            const button = new St.Button({
                style_class: 'satchel-button',
                icon_name: icon,
                x_expand: true,
                accessible_name: _(name),
            });
            button.connect('clicked', () => this._onGroup(id));
            this.groups.add_child(button);
            this._groupButtons.set(id, button);
        }
    }
}
