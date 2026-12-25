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

- New entries can be made inside the popup without the mouse: Ctrl+N opens a name and value form, Enter saves, Esc cancels. Text already typed in the search box becomes the name.
- When a search finds no Quill entry, the list offers "New Quill entry" as its last row.
- Ctrl+T on a clip names it, which turns it into a Quill entry. Ctrl+E edits an entry.

**Emoji**: offline keyword search, most used first.

**Shelf**: drag files and folders in at the top bar, and drag them out later. Holds links to files, not copies.

**Paste stack**: copy several items, then paste them in order.

**Smart actions**: open links, preview colours, format JSON, change case.

**Copy text from the screen**: select an area, read it offline with Tesseract.

## Requirements

- **Plug and play:** one extension to install, with no separate app and no setup step.
- **Works without GTK:** only the shelf window and the settings window use GTK 4. If GTK can't start, everything except those two keeps working, and the shelf says why it is unavailable.
- **Optional tools stay optional:** without Tesseract, only copying text from the screen is unavailable.
- **Every action works from the keyboard and with the mouse**, in the popup, the top bar menu and the shelf.
- **Settings cover each feature:** shortcuts, history size, clip size, private mode, Quill entries, shelf behaviour and screen text language.
- **Fast:** the popup opens in under 50 ms.
- **Light:** no polling and no timers while idle, so idle CPU use is about zero. Work happens only on a copy, a key press or a drag. The shelf helper does not run until it is needed.
- **Settings live in GNOME's Extensions app**, through the extension's own preferences window.

## Settings

| Page | Settings |
|---|---|
| General | Top bar icon, tabs shown and their order |
| Appearance | Popup width and height, position (text cursor, pointer or centre), style (system, light or dark), row density, keyboard hints; with a reset button |
| Quill | Add, edit, search and delete entries |
| Shortcuts | Edit or clear each shortcut, with a warning when it is already taken |
| Clipboard | History size, clip size, private mode, clear history |
| Shelf and screen text | Open the shelf on drag, text language |

- Changes apply at once, without a restart.
- At least one tab stays on. Turning a tab off also takes it out of the search.
- With the top bar icon hidden, settings stay reachable from the popup and the Extensions app.

## Quality bar

- A README with real screenshots.
- Automated unit and headless Shell tests.
- No Satchel warnings in the Shell log.
- A changelog, contributing guide, security policy, and issue and pull request templates.
- Code that meets the standards in `CONTRIBUTING.md`, checked in a review before each release.

## Shortcuts

| Shortcut | Action |
|---|---|
| Super+X | Clipboard |
| Super+. | Quill and Emoji |
| Super+Shift+X | Copy text from the screen |
| Super+Shift+V | Paste the next item from the paste stack |
| Super+Shift+D | Shelf |

## Proposed, not confirmed

- Keep pinned items plus the last 100 unpinned items across restarts.
- Inline maths in the search box.

## Not planned

A list of excluded apps (copies marked secret by password managers are still skipped). Fill-in snippets; zip, resize or convert actions; window snapping; app launching; AI chat.

## Order

1. Tests: paste at the cursor in a browser, editor and terminal; open the shelf during a drag.
2. Popup and clipboard
3. Quill and Emoji tabs
4. Shelf
5. Paste stack, smart actions, copying text from the screen

## Publishing

Under the GitHub account A5CENSION-SRT, then on extensions.gnome.org. The extension ID `satchel@a5cension-srt.github.io` must not change after the first release.

After the first version works: a short welcome that helps set shortcuts, and an import from Clipboard Indicator. Both are proposals, not confirmed.
