# Satchel plan

## Shape

- A GNOME Shell extension (GJS) owns shortcuts, the clipboard, the popup and pasting.
- A small GTK 4 helper window, also GJS, owns the shelf, because the Shell's drag-and-drop handler does not expose the dropped files.
- Disk work is always asynchronous, since extension code shares a thread with the desktop.

## Features

**Popup**: one popup at the text cursor (or the mouse pointer when the app does not report one), with Clipboard, Quill and Emoji tabs.

- Typing searches all tabs, listing the opened tab first. Choosing a tab limits the search to it.
- An exact Quill name always ranks first.
- Arrows move, Tab changes tab, Enter pastes and copies, Shift+Enter pastes as plain text, Ctrl+P pins.

**Clipboard**: text, images, files, links, colours and emoji. Pins, tags, reordering, private mode and merged duplicates. Entries marked secret by password managers are skipped.

**Quill**: saved values found by name. A pinned clip with a tag is a Quill entry.

**Emoji**: offline keyword search, most used first.

**Shelf**: drag files and folders in at the top bar, and drag them out later. Holds links to files, not copies.

**Paste stack**: copy several items, then paste them in order.

**Smart actions**: open links, preview colours, format JSON, change case.

**Copy text from the screen**: select an area, read it offline with Tesseract.

## Shortcuts

| Shortcut | Action |
|---|---|
| Super+X | Clipboard |
| Super+. | Quill and Emoji |
| Super+Shift+X | Copy text from the screen |

## Proposed, not confirmed

- Keep pinned items plus the last 100 unpinned items across restarts.
- Inline maths in the search box.

## Not planned

Fill-in snippets; zip, resize or convert actions; window snapping; app launching; AI chat.

## Order

1. Tests: paste at the cursor in a browser, editor and terminal; open the shelf during a drag.
2. Popup and clipboard
3. Quill and Emoji tabs
4. Shelf
5. Paste stack, smart actions, copying text from the screen
