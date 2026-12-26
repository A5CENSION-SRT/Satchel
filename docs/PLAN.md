# Satchel plan

## Shape

- A GNOME Shell extension (GJS) owns shortcuts, the clipboard, the popup and pasting.
- A small GTK 4 helper window, also GJS, owns the shelf, because the Shell's drag-and-drop handler does not expose the dropped files.
- Disk work is always asynchronous, since extension code shares a thread with the desktop.

## Features

**Popup**: one popup at the text cursor (or the mouse pointer when the app does not report one), with All, Clipboard, Emoji and Quill tabs.

- It opens on All, where typing searches everything. Super+X lists clips first there, and Quill entries after all of them. Super+. lists Quill and emoji first. Any other tab limits the search to itself.
- The Clipboard tab lists no Quill entries, but a search there finds them too. With the Quill tab turned off, they are listed as pinned clips.
- Alt+1 to Alt+9 paste one of the first nine items at once. Rows show their number.
- The letters that match the search are highlighted.
- With "Paste directly" turned off in settings, choosing an item only copies it.
- Choosing an item closes the popup and pastes at the text cursor straight away. Without a place to paste, the item is copied and a brief "Copied" says so, as it does for Ctrl+C.
- Ctrl++ and Ctrl+- make the popup bigger and smaller, Ctrl+0 restores the default size, and Ctrl with the mouse wheel does the same. The size is remembered.
- Everything moves with the curve and the times of GNOME's own menus and lists: 150 ms for what appears, disappears or changes its size, 100 ms for scrolling. Another page, such as the actions, slides in over 200 ms while the last one fades. None of it delays typing or pasting.
- Rows slide to their new places when a clip is removed, restored or moved. The shelf changes its height smoothly.
- With GNOME's setting for reduced motion, things fade instead of moving. With animations turned off in the system, everything changes at once.
- With Blur my Shell installed, the popup takes on its blur for menus, with the user's own pipeline. Text stays readable over any window. A setting turns this off for Satchel.
- Everything lines up on the same left and right edges, with or without a scroll bar. The popup is only as tall as its content needs.
- An exact Quill name always ranks first.
- Left and Right change the tab too, and move along a row of emoji first.
- Choosing an emoji keeps the popup open, for several in a row. Shift+Enter inserts one and closes.
- Several clips can be marked, with Shift+Up and Shift+Down, Ctrl+S, Ctrl and a click, or Shift and a click for all in between, and then pasted, copied, removed or put on the paste stack together. They stay marked while something else is searched for. Once one is marked, a plain click marks more. Texts are joined, one per line, files are pasted as one list, and images one after the other.
- Arrows move, Tab changes tab, Enter pastes and copies, Shift+Enter pastes copied files as their paths, Ctrl+P pins, Ctrl+F filters, Ctrl+Home and Ctrl+End go to the first and last item.

**Clipboard**: text, images, files, links, colours and emoji. Pins, tags, reordering, private mode and merged duplicates. Entries marked secret by password managers are skipped.

- Each row names its kind: text, link, email, phone number, colour, image or files. Details follow in a second line, such as "Text, 3 lines, 142 characters, 5 min ago" or "PNG image, 1920 × 1080, 240 kB".
- Images show a thumbnail and are labelled as images. Files show their names and count.
- A card beside the selected row shows what the row leaves out, the full text or a large image, and follows the selection at once, so that clips can be skimmed with the arrow keys. Ctrl+I or a button goes from there to all details, and then turns it off. The details are kind, size, length, formats and when it was copied and last used.
- The source app is shown when it is known.
- Phone numbers are recognised with or without a country code, but not dates, prices, IP addresses or other long numbers. Smart actions copy the number without spaces, or call it when an app handles `tel:` links.

**Quill**: saved values found by name. A pinned clip with a tag is a Quill entry.

- An empty Quill tab suggests common entries to fill in: address, email and phone number.
- New entries can be made inside the popup without the mouse: Ctrl+N opens a name and value form, Enter saves, Esc cancels. Text already typed in the search box becomes the name. Names are unique: a name that is taken is pointed out, and Enter again replaces that entry.
- When a search finds no Quill entry, the list offers "New Quill entry" as its last row.
- Deleting or unpinning an entry asks first, in the popup and in the settings. It can still be undone afterwards.
- Ctrl+T on a clip names it, which turns it into a Quill entry. Ctrl+E edits an entry.

**Clear history**: Ctrl+Shift+Delete or the actions menu, after a question. Pinned clips, notes and Quill stay, and undo works.

**Undo**: a deleted clip can be brought back for 5 minutes, with Ctrl+Z in the popup or an Undo button.

- It returns with its pin, name, place and image. Clearing the history can be undone too.
- After 5 minutes it is deleted from disk for good, or at the next start when the computer was off by then. Locking the screen changes nothing.
- Removing the name of a Quill entry, or replacing its text, can be undone too.
- The timer runs only while something is waiting to be deleted.

**Filters**: `text:`, `link:`, `email:`, `phone:`, `color:`, `image:`, `file:`, `note:` and `pinned:` at the start of a search show only that kind, and can be combined with search words. A filter button offers the same choices to the mouse.

**Quick note**: type in the search box and press Ctrl+Enter to keep it as a pinned note, found again with `note:`. No separate notes app or window.

**QR code**: shows any text or link as a QR code in the popup, large enough to scan, from the smart actions menu or Ctrl+Q. Made on this computer. Text that is too long for a QR code says so.

**Auto-clear**: deletes unpinned clips after a chosen number of days. Off by default; pinned clips, notes and Quill entries are never touched.

**Quill backup**: export entries to a JSON file and import them again from settings. Importing adds entries, asks before replacing one with the same name, and rejects files it can't read without changing anything.

**Emoji**: offline keyword search. The ones you use most move up, then come the commonly used ones, then all others. Rare emoji are always found too.

**Shelf**: drag files and folders in at the top bar, and drag them out later. Holds links to files, not copies. It always opens in the middle of the top bar, under the clock, on the screen in use. It looks like a part of the bar: in its colour, joined by curves, growing out of it and going back into it. It opens and closes smoothly, and the drop area lights up with an icon as a file comes close.

- It opens at the clock like a dock: when the pointer rests there for a moment, or at once when it pushes against the edge above. It closes shortly after the pointer has left. A click on the clock still opens the calendar, and closes the shelf. Settings change both delays or turn this off.
- A text that is dropped becomes a quick note in Satchel, and stands on the shelf as one. It is the same note: deleted in Satchel, it leaves the shelf. Taken off the shelf, it stays in Satchel. A double click shows it in the popup.
- A quick note can be written on the shelf, and the clipboard added to it, with buttons or Ctrl+N and Ctrl+V. What a password manager marked as secret is refused.
- Ctrl+D in the popup puts clips on the shelf. Texts become quick notes on the way.
- Items are selected as in a file manager: a click selects one, Ctrl adds or takes away one, and Shift selects all in between. The selected items, or all when none is selected, are dragged out, pasted into the app behind the shelf, copied or removed together. Ctrl+Enter pastes from the keyboard. A double click opens an item.
- Clear asks before it empties the shelf. Files stay where they are. The arrows, Enter and Esc answer.
- Below a see-through bar, Blur my Shell blurs what is behind the shelf, with the effect chosen for menus. Without it, the shelf takes the colour of the bar that suits its text best, and fades it to grey rather than making it muddy.
- There is no icon for it in the top bar. The menu of Satchel shows how many items it has.

**Paste stack**: copy several items, then paste them in order.

**Smart actions**: open links, preview colours, format JSON, change case.

**Copy text from the screen**: select an area, read it offline with Tesseract.

## Requirements

- **Plug and play:** one extension to install, with no separate app and no setup step.
- **Works without GTK:** only the shelf window and the settings window use GTK 4. If GTK can't start, everything except those two keeps working, and the shelf says why it is unavailable.
- **Optional tools stay optional:** without Tesseract, only copying text from the screen is unavailable.
- **Every action works from the keyboard and with the mouse**, in the popup, the top bar menu and the shelf.
- **Settings cover each feature:** shortcuts, history size, clip size, private mode, Quill entries, shelf behaviour and screen text language.
- **Fast:** the popup opens in about 50 ms or less.
- **Light:** no polling and no timers while idle, so idle CPU use is about zero. Work happens only on a copy, a key press or a drag. The shelf helper keeps running, as the shelf has to open at once at the clock. It takes no CPU time then, and about 65 MB of memory. With that turned off, it stops 5 minutes after it was last used.
- **Settings live in GNOME's Extensions app**, through the extension's own preferences window.

## Settings

| Page | Settings |
|---|---|
| General | Top bar icon, tabs shown and their order |
| Appearance | Popup width and height, position (text cursor, pointer or centre), style (system, light or dark), row density, keyboard hints, preview, blur (shown when Blur my Shell is on); with a reset button |
| Quill | Add, edit, search and delete entries; export and import |
| Shortcuts | Edit or clear each shortcut, with a warning when it is already taken |
| Clipboard | Paste directly or only copy, history size, clip size, auto-clear, private mode, clear history |
| Shelf and screen text | Open the shelf on drag and at the clock, both delays, blur; text language |

- Changes apply at once, without a restart.
- At least one tab stays on. Turning a tab off also takes it out of the search.
- With the top bar icon hidden, settings stay reachable from the popup and the Extensions app.

## Quality bar

- A README with real screenshots.
- Automated unit and headless Shell tests, and tests of the release files. GitHub runs all of them for each change.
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

## Second release, proposed

Colour picker; date and time entries; quick maths and units; joining clips; cleaning tracking codes from links; symbols tab.

## Not planned

A list of excluded apps (copies marked secret by password managers are still skipped). Fill-in snippets; zip, resize or convert actions; window snapping; app launching; AI chat.

## Order

1. Tests: paste at the cursor in a browser, editor and terminal; open the shelf during a drag.
2. Popup and clipboard
3. Quill and Emoji tabs
4. Shelf
5. Paste stack, smart actions, copying text from the screen

## Verification checklist

Checked in the real Shell with real key presses and pointer events, not by calling functions:

- [x] Each of the five shortcuts does its job, still works after being changed in settings, and stops when cleared
- [x] Text, links, email addresses, phone numbers, colours, images and files are recorded, labelled and pasted back intact
- [x] Pasting into a GTK app, a browser and a terminal
- [x] Every popup key, and the same actions with the mouse
- [x] Popup at the text cursor, at the pointer, at screen edges and on a second monitor
- [x] Pins, tags, order and images survive a restart
- [x] Undo restores everything within 5 minutes; after that the clip and its files are gone from disk
- [x] Filters, quick notes and auto-clear, including that auto-clear keeps pinned clips, notes and Quill entries
- [x] QR codes scan with a phone, and match what GNOME's library makes, module by module
- [x] Quill export and import give back the same entries; a damaged file changes nothing
- [x] Private mode and secret clips record nothing
- [x] Shelf: drag in, drag out, keyboard use, restart, missing files
- [x] Text read from the screen
- [x] Every setting takes effect at once
- [x] Works with the shelf helper broken and with Tesseract missing
- [x] Turning Satchel off and on ten times, or in the middle of something, leaves nothing behind and logs nothing
- [x] Nothing is recorded or opened while the screen is locked
- [x] On screens with a scale of 125% and 200%
- [x] Popup opens in about 25 to 60 ms, 70 ms with 1000 clips; idle CPU use about zero
- [ ] A week of daily use on a real desktop, with other extensions and the screen lock

## Publishing

Under the GitHub account A5CENSION-SRT, then on extensions.gnome.org. The extension ID `satchel@a5cension-srt.github.io` must not change after the first release.

After the first version works: a short welcome that helps set shortcuts, and an import from Clipboard Indicator. Both are proposals, not confirmed.
