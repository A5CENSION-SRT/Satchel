// SPDX-License-Identifier: GPL-3.0-or-later

import {gettext as _, ngettext} from 'resource:///org/gnome/shell/extensions/extension.js';

import {actionsFor} from '../lib/actions.js';
import {clipTitle} from './details.js';

// Longer texts are neither transformed nor edited here, as that would block
// the Shell for too long.
const MAX_EDITABLE = 20000;

// Everything that can be done with the selected item, for the actions list, the
// keys and the buttons. The popup does what changes the view.
export class Commands {
    constructor({store, list, searchBox, footer, onStack, popup}) {
        this._store = store;
        this._list = list;
        this._searchBox = searchBox;
        this._footer = footer;
        this._onStack = onStack;
        this._popup = popup;
    }

    // Returns [{label, icon, shortcut, key, run}], without what does not apply.
    getAll() {
        const {marked} = this._list;
        return marked.length > 0 ? this._getForMarked(marked) : this._getForItem();
    }

    _getForMarked(clips) {
        return listCommands(null, {
            pastePlain: clips.some(({kind}) => kind === 'files')
                ? () => this._popup.pasteMarked({plain: true}) : null,
            copy: () => this._popup.pasteMarked({copyOnly: true}),
            mark: () => this._list.toggleMark(),
            addToStack: () => {
                clips.forEach(clip => this._onStack(clip));
                this._list.clearMarks();
                this._footer.setMessage(_('Added to the paste stack'));
            },
            remove: () => this.remove(),
        });
    }

    _getForItem() {
        const {clip, emoji} = this._list.item ?? {};
        if (!clip && !emoji)
            return [];

        const {item} = this._list;
        const when = (condition, callback) => condition ? callback : null;
        return listCommands(clip, {
            copy: () => this._popup.paste(item, {copyOnly: true}),
            // Other clips have no formatting that could be left out.
            pastePlain: when(clip?.kind === 'files', () => this._popup.paste(item, {plain: true})),
            showQr: when(clip?.text && clip.kind !== 'files', () => this._popup.openQr(item)),
            mark: when(clip, () => this._list.toggleMark()),
            togglePin: when(clip, () => this._togglePin(clip)),
            rename: when(clip, () => this._popup.openName(item)),
            edit: when(clip?.tag && clip.text && clip.text.length <= MAX_EDITABLE,
                () => this._popup.openForm(item)),
            addToStack: when(clip, () => {
                this._onStack(clip);
                this._footer.setMessage(_('Added to the paste stack'));
            }),
            moveUp: when(this._findNeighbour(-1), () => this.reorder(-1)),
            moveDown: when(this._findNeighbour(1), () => this.reorder(1)),
            remove: when(clip, () => this.remove()),
        });
    }

    // The ones that depend on the text, such as opening a link.
    getSmart() {
        const clip = this._list.item?.clip;
        if (!clip || this._list.marked.length > 0 || clip.text.length > MAX_EDITABLE)
            return [];
        return actionsFor(clip).map(({id, label, icon}) => ({
            label: _(label),
            icon,
            run: () => this._popup.runAction(id, clip),
        }));
    }

    // An entry of Quill was made on purpose, so it is not lost by one wrong key.
    remove() {
        const {marked, item} = this._list;
        const clips = marked.length > 0 ? marked : [item.clip];
        const names = clips.map(({tag}) => tag).filter(tag => tag);
        if (names.length === 0) {
            this._remove(clips);
            return;
        }
        this._popup.confirm({
            title: clips.length === 1
                ? _('Delete “%s”?').format(names[0])
                : ngettext('Delete %d clip?', 'Delete %d clips?', clips.length).format(clips.length),
            details: clips.length === 1
                ? _('You can bring it back for 5 minutes with Ctrl+Z.')
                : _('Among them from Quill: %s').format(names.join(', ')),
            label: _('Delete'),
            run: () => this._remove(clips),
        });
    }

    _togglePin(clip) {
        const run = () => this._store.setPinned(clip.id, !clip.pinned);
        if (!clip.tag) {
            run();
            return;
        }
        this._popup.confirm({
            title: _('Unpin “%s”?').format(clip.tag),
            details: _('It loses its name and leaves Quill, and is kept in the clipboard history.'),
            label: _('Unpin'),
            run,
        });
    }

    _remove(clips) {
        this._store.remove(...clips.map(({id}) => id));
        this._list.clearMarks();
        this._footer.setMessage(clips.length === 1
            ? _('Removed')
            : ngettext('Removed %d clip', 'Removed %d clips', clips.length).format(clips.length));
    }

    undo() {
        const ids = this._store.undo();
        if (ids.length === 0)
            return;
        this._popup.selectClip(ids[0]);
        this._footer.setMessage(ids.length === 1
            ? _('Restored “%s”').format(clipTitle(this._store.get(ids[0])))
            : ngettext('Restored %d clip', 'Restored %d clips', ids.length).format(ids.length));
    }

    reorder(step) {
        const neighbour = this._findNeighbour(step);
        if (!neighbour)
            return;
        // The Quill list leaves out clips, so this can be more than one step.
        const {clip} = this._list.item;
        const {clips} = this._store;
        this._store.move(clip.id, clips.indexOf(neighbour) - clips.indexOf(clip));
    }

    // The clip to trade places with. The order can only be changed in the
    // unfiltered list, and pinned clips stay above the others.
    _findNeighbour(step) {
        const {items, selected, item} = this._list;
        const neighbour = items[selected + step]?.clip;
        if (this._searchBox.text || !neighbour || neighbour.pinned !== item?.clip?.pinned)
            return null;
        return neighbour;
    }
}

// In the order of the actions list. `run` has a function for each command that
// applies. `key` goes with Ctrl.
function listCommands(clip, run) {
    return [{
        label: _('Paste as plain text'),
        icon: 'edit-paste-symbolic',
        shortcut: _('Shift+Enter'),
        run: run.pastePlain,
    }, {
        label: _('Copy'),
        icon: 'edit-copy-symbolic',
        shortcut: _('Ctrl+C'),
        key: 'c',
        run: run.copy,
    }, {
        label: _('Select or unselect'),
        icon: 'object-select-symbolic',
        shortcut: _('Ctrl+S'),
        key: 's',
        run: run.mark,
    }, {
        label: _('Show QR code'),
        icon: 'view-grid-symbolic',
        shortcut: _('Ctrl+Q'),
        key: 'q',
        run: run.showQr,
    }, {
        label: clip?.pinned ? _('Unpin') : _('Pin'),
        icon: 'view-pin-symbolic',
        shortcut: _('Ctrl+P'),
        key: 'p',
        run: run.togglePin,
    }, {
        label: clip?.tag ? _('Rename') : _('Save to Quill'),
        icon: 'user-bookmarks-symbolic',
        shortcut: _('Ctrl+T'),
        key: 't',
        run: run.rename,
    }, {
        label: _('Edit'),
        icon: 'document-edit-symbolic',
        shortcut: _('Ctrl+E'),
        key: 'e',
        run: run.edit,
    }, {
        label: _('Add to paste stack'),
        icon: 'list-add-symbolic',
        shortcut: _('Ctrl+Space'),
        key: ' ',
        run: run.addToStack,
    }, {
        label: _('Move up'),
        icon: 'go-up-symbolic',
        shortcut: _('Alt+Up'),
        run: run.moveUp,
    }, {
        label: _('Move down'),
        icon: 'go-down-symbolic',
        shortcut: _('Alt+Down'),
        run: run.moveDown,
    }, {
        label: _('Remove'),
        icon: 'user-trash-symbolic',
        shortcut: _('Delete'),
        run: run.remove,
    }].filter(command => command.run);
}
