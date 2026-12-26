# Architecture

`extension.js` creates the parts below and connects them. Parts don't import each other except where stated; they receive what they need in their constructor. Every part with resources has `destroy()`, which undoes everything and is safe to call once at any time, including while async work is pending.

```
Meta.Selection -> ClipboardMonitor -> Store -> Popup -> Paster -> focused app
                                        ^        |
                       prefs.js --D-Bus-+        +-- lib/search.js, lib/emoji.js, lib/actions.js
drag signals -> ShelfController -> shelf/shelf.js (separate GTK 4 process)
```

## Findings from testing on GNOME 50.1

- `Main.inputMethod.commit(text)` inserts text into the focused client, emoji included. After a Shell popup closes, wait until `Main.inputMethod.currentFocus` is set again (about 5 ms).
- `Main.inputMethod.commit()` sends its text with the next update of the stage, to whatever has the keyboard then. A grab taken back at once gets the text itself, so `Frame.lendKeyboard()` waits for `after-update`.
- Keys typed into a Shell entry go through IBus and come back later. A handler that acts on Enter at once overtakes the letters before it, so handle only events with `FLAG_INPUT_METHOD`.
- IBus takes Super+. for its own emoji picker while a text field has focus. Changing `hotkey` in `org.freedesktop.ibus.panel.emoji` frees it at once.
- GJS can't implement `Meta.SelectionSource.read_async()`, so a clip goes back on the clipboard in one format, offered under several names.
- Blur my Shell blurs any actor with the style class `popup-menu-content` below a direct child of `Main.uiGroup`, removes its background and adds `bms-popup-blurred` to it. The class `bms-popup-blur-skip` opts out, `bms-popup-blur-target` opts in.
- The Shell imports an automation script before it listens for the end of its own start. A script that takes long to load never runs, so `tests/shell/start.js` loads the tests later.
- Without a graphics card the Shell turns animations off, unless it runs with `--force-animations`.
- GdkPixbuf's `*_async` loaders block the main loop for 200 to 370 ms with a 4K PNG; `get_file_info_async()` only reads the size. `St.TextureCache.load_file_async()` does not block, but never reports an unreadable file.
- Only windows and the stage have `paint_to_content()`, which takes a picture in the same frame. Key presses bubble only to actors that are `reactive`.
- The stage's `presented` signal can't be used from GJS; `after-update` works. One notch of a mouse wheel arrives as two events, one smooth and one with a direction.
- When an app exits, Mutter puts its text back on the clipboard without a password manager's secret mark.
- Call `launcher.close()` after `Meta.WaylandClient.new_subprocess()`, or the window of a stopped client stays on screen.
- GNOME Shell 50 depends on GnomeQR (`gi://GnomeQR`), whose `generate_qr_code_async()` makes QR codes off the main thread. Its error message repeats the text, so it must not be logged or shown.
- The caret is reported by the signal `cursor-location-changed` of `Main.inputMethod`, also for the Shell's own entries, so ignore it while one of them has focus. After a commit, GTK apps and Firefox report the old place until the next key press.
- `Main.wm.addKeybinding()` succeeds even when other keys clash; only `global.display.grab_accelerator()` tells whether they are free.
- `global.backend.get_dnd()` emits `dnd-enter`, `dnd-position-change` and `dnd-leave` for client drags, outside the overview too.
- A window started through `Meta.WaylandClient.new_subprocess()` can be identified with `owns_window()`, given `set_type(Meta.WindowType.DOCK)` and moved with `move_frame()`. It receives file drops and does not take focus.

## Data

```js
// Clip
{
    id,        // string, unique
    kind,      // 'text' | 'link' | 'email' | 'phone' | 'color' | 'image' | 'files'
    text,      // plain text; for files, one path per line; for images ''
    textBlob,  // file name in the blob directory for a long text, or ''
    formats,   // [{mime, blob, size}], the same for images and copied files
    hash,      // identifies equal content
    pinned,    // boolean
    tag,       // '' or a name; a pinned clip with a tag is a Quill entry
    note,      // boolean: a quick note, always pinned
    app,       // name of the app it was copied from, or ''
    width, height,   // of images, 0 when unknown
    created, used,   // ms since the epoch
}
```

Kept in `~/.local/share/satchel/`: `clips.json` (index) and `blobs/`. Directory mode 0700, files 0600.

## Modules (all under `src/extension/`)

### lib/store.js — `export class Store`
Uses Gio, GLib and GdkPixbuf (for image sizes) only. All I/O is async.
- `new Store({dir, historyLimit = 100, undoTime})`; `undoTime` in ms is for tests.
- `async load()`; a missing file is an empty store. A corrupt index is renamed to `clips.json.broken`, never deleted.
- `clips` — array in display order: pinned first (manual order), then unpinned (newest first).
- `async add({text, formats: [{mime, bytes}], app})` -> clip. `bytes` is `GLib.Bytes`. Equal content moves to the top and keeps its pin and tag. `kind` is worked out here via `detectKind`.
- `async addQuill(tag, text)` -> clip, pinned and tagged. Names are unique, ignoring case, accents and spaces around them: when the name is taken, that entry gets the new text. `quillNamed(tag)` -> clip or null, so that callers can ask first.
- `remove(...ids)`, `setPinned(id, pinned)`, `setTag(id, tag)` (a tag pins the clip; unpinning clears the tag), `setText(id, text)`, `move(id, delta)` (within its pinned/unpinned group), `touch(id)` (used now; unpinned go to the top), `clearUnpinned()`, `setHistoryLimit(n)`, `get(id)`
- `async addNote(text)` -> clip, pinned, with `note` set.
- `remove(...ids)` and `clearUnpinned()` can be undone for 5 minutes: `canUndo`, and `undo()` -> ids of the clips that came back, with pin, tag, place and files. Each removal is one step, newest first. After that the files are deleted. The index keeps removed clips too, because the Shell turns extensions off while the screen is locked. A clip dropped by the history limit or by auto-clear can't be brought back.
- `setAutoClearDays(n)`: drops unpinned clips not used for `n` days, 0 for never. One timer, set for the next clip to expire; none when there is nothing to do.
- `async readFormats(id)` -> `[{mime, bytes}]`
- `blobPath(id, mimePrefix)` -> absolute path or null, for thumbnails
- `connect(callback)` -> handler id, called after every change; `disconnect(id)`
- `async flush()`; saves are debounced (500 ms) and atomic. `destroy()` starts a final save.
- `detectKind(text, mimes)` exported.

### lib/clipFiles.js, lib/content.js
- `ClipFiles` reads and writes the index and the blobs. A damaged index is set aside for a week; `store.isDamaged` tells.
- `content.js` tells the kind of copied content, its files, and whether two are the same.

### lib/search.js
- `export function search({query, scope, first, clips, emoji, limit = 60, tabs})` -> `[{type: 'clip'|'quill'|'emoji', clip?, emoji?}]`
- `scope`: `'all' | 'clipboard' | 'quill' | 'emoji'`. In `'all'`, results of `first` (`'clipboard'`, or `'quill'` meaning Quill then emoji) come before the others.
- A query can start with filters: `text: link: email: phone: color: image: file: note: pinned:`. They limit the results to clips of that kind and combine with search words. `export const FILTERS` -> `[{id, label, icon}]`, `id` being the word before the colon.
- An exact tag match is always first, then tag prefix. A tagged clip appears once, as `quill`: after the clips when `first` is `'clipboard'`, and in the scope `'clipboard'` only in answer to a query. It is a `clip` only when `tabs` leaves out Quill. Case and accents are ignored; all query words must match.
- `export function findMatches(text, query)` -> `[[start, end]]`, the parts of `text` that match the words of the query, as string indices into the original text, sorted and not overlapping. Filters are left out.
- `tabs` lists the sections that `'all'` may include.
- An empty query returns the default listing for the scope or `first`.

### lib/emoji.js — `export class EmojiIndex`
- `async load(file)` reads `emoji.json` (`[{c, n, k, g}]`: characters, name, keywords, group number). `usage` is an object from characters to numbers, set by the caller. `use(c)` counts one use: all numbers fade a little and that of `c` grows by one, so that both frequent and recent use count. Emoji that have faded away are dropped.
- The order weighs three things: how well the word matches, how common the emoji is in general, and how much this user uses it. Your own use outweighs the others after a few times, not after one. Every matching emoji stays in the results, the rare ones further down.
- `search(query, limit)` -> `[{c, n}]`; `list(group)`; `groups` -> `[{id, name, icon}]`.
- `emoji.json` is generated by `tools/build-emoji.py` from the data inside the installed GTK 4 library, and committed.

### lib/actions.js
- `export function actionsFor(clip)` -> `[{id, label, icon}]`; `export function applyAction(id, clip)` -> `{text}` to paste, `{text, copyOnly: true}` to copy, `{uri}` to open, or null when it does not apply.
- Actions: open link, write email, call number, copy number without spaces, format JSON, upper/lower/title case, trim whitespace. `export function parseColor(text)` -> CSS colour string or null.

### lib/phone.js
- `export function parsePhone(text)` -> the number as dialled, or null.

### lib/backup.js
- `export function exportQuills(quills)` -> JSON as bytes, from `[{tag, text}]`; `export function parseQuills(bytes)` -> `[{tag, text}]`, or throws an error with a message fit to show.

### platform/clipboardMonitor.js — `export class ClipboardMonitor`
- `new ClipboardMonitor({onClip, isPaused, maxBytes})`; `onClip({text, formats, app})`, `app` being the name of the focused app or ''. `isPaused` is a function called at copy time; `maxBytes` is a number and can be set later as a property.
- Reads the formats of one copy that can be pasted again: text, one best image format, `text/uri-list`, `x-special/gnome-copied-files`. Drops copies that carry a password manager's secret mark. A newer copy cancels the reading of the older one.
- `async setClip([{mime, bytes}])` puts the most useful format on the clipboard without it being recorded again. Files are offered under the plain text names too, so that text fields get their address.

### platform/paster.js — `export class Paster`
- `new Paster({monitor})`
- `async paste({text, formats, plain, clipboardOnly})` -> whether it was pasted, not only copied: always sets the clipboard; then, once the client has focus, commits single-line text directly or simulates a paste. Terminals must not receive Ctrl+V. Images, files, multi-line text and rich text use the simulated paste. `clipboardOnly` stops after setting the clipboard.

### platform/caret.js
- `export class Caret`: `getAnchor()` -> `{x, y, width, height}` in stage coordinates: the caret when it is known and inside the focused window, else the pointer. It follows the signal `cursor-location-changed` of `Main.inputMethod`.

### platform/screenText.js — `export class ScreenText`
- `new ScreenText({getLanguage})`; `async capture()` -> recognised text, `''` when none, `null` when cancelled. Uses the Shell's `SelectArea` and `Shell.Screenshot`, enlarges the image, and pipes it to `tesseract` without writing a file. Throws an error with a message fit to show when Tesseract is missing.

### ui/popup.js — `export class Popup`
- `new Popup({store, emojiIndex, settings, onPaste, onPasteParts, onAction, onStack, openPrefs})`
- `open(first, anchor)` with `first` `'clipboard'` or `'quill'`; `close()`; `isOpen`. `prepare()` draws it once, unseen, in idle time; call it when clips and emoji are loaded.
- Follows the `tabs` and `popup-*` settings while open, without a restart. Ctrl+N and Ctrl+E open the Quill form inside the popup.
- `onPaste({clip?, emoji?, plain, copyOnly})`, `onAction(actionId, clip)`, `onStack(clip)`, `onShelf(clips)`. The popup closes itself before calling `onPaste` and `onAction`, except for an emoji, for which it only gives the keyboard back. `onPasteParts(parts, clips, copyOnly)` is for several clips, with the parts from `joinClips()`.

| File in `ui/` | Job |
|---|---|
| `popup.js` | Holds the state and connects the parts below |
| `frame.js`, `placement.js` | The window: panels, grab, animations, blur; and where it goes |
| `resultList.js`, `rows.js`, `lineView.js` | The list and its selection; its rows; a column in which only the lines in view exist |
| `results.js` | What the list shows |
| `searchBox.js`, `tabBar.js`, `footer.js` | The controls around the list |
| `keys.js`, `commands.js` | Which key does what; what can be done with a clip |
| `quillForm.js`, `preview.js`, `qrView.js`, `confirmView.js` | The other views |
| `images.js`, `roundedImage.js` | Load images; draw them with round corners |
| `details.js`, `labels.js`, `warmUp.js` | Texts about a clip, label helpers, first drawing |

### ui/indicator.js — `export const Indicator` (a `PanelMenu.Button`)
- `setShelfCount(count)` shows it in the menu.
- `new Indicator({settings, stack, onOpen, onCopyScreenText, onToggleShelf, openPrefs})`: menu with those entries, a private mode switch, a "Collect copies" switch and the stack count. The icon shows private mode.

### lib/pasteStack.js — `export class PasteStack`
- `collecting` (boolean), `ids`, `push(id)`, `next()` -> id or null, `clear()`, `connect(cb)`, `disconnect(id)`. Adding does not remove duplicates; order is first in, first out.

### lib/parts.js
- `joinClips(clips, plain)` -> `[{kind: 'text' | 'files' | 'image', text, clip}]`, the pastes that several clips take. `linesToUris(text)` and `urisToLines(uris)` convert lists of files.

### platform/shortcuts.js — `export class Shortcuts`
- `new Shortcuts({settings, openPrefs, handlers})`, `handlers` being an object from settings key to function. Binds them, follows changes to the settings, and tells the user once when a shortcut is already taken.
- Keys that IBus uses for its emoji picker are taken from it, noted in `ibus-keys` and given back when the shortcut changes or Satchel is turned off.

### platform/motion.js
- The times and the curve of all movements in the Shell, the same as GNOME's own menus and lists. `moving(motion)` and `sliding(distance)` leave out movement when the user prefers less of it, so that things only fade. `shelf/style.css` does the same for the shelf.

### platform/barLook.js, platform/timeouts.js
- `getBarLook(monitor)` -> `{color, dark}`, the background for the shelf and whether it is meant for light text.
- `Timeouts` keeps named one-shot timers: `start(name, delay, callback)`, `stop(name)`, `stopAll()`.

### platform/messages.js
- `tell(title, body?)` shows a short notification. `createMessage(title, body)` and `show(message)` do it in two steps, for one with actions that stays in the list. All are under Satchel's name and logo. `clearMessages()` removes them.

### platform/shelfController.js — `export class ShelfController`
- `new ShelfController({extensionPath, settings, idleTime, onPaste, onNote, onOpenNote, onCount})`; `toggle()`, `show()`, `hide()`, `put({uris, images})`, `setNotes([{id, text}])`.
- Shows the tray centred under the top bar when a client drag comes near it anywhere along its width, or when `clockArea.js` tells that the pointer is at the clock. Neither gives it the focus. The helper starts a few seconds after login, and is restarted at most once if it crashes.
- `glass.js` adds a layer below the contents of the window for Blur my Shell, which looks for the class `bms-popup-blur-target` in windows as well.
- The keyboard belongs to the app behind the tray, so the helper asks the Shell whether Shift or Ctrl is down, and a click waits for the answer.
- The helper asks for the keyboard with a `keyboard` event, to answer a question, write a note or read the clipboard, and gives it back after.

### shelf/shelf.js
- Notes are kept as `satchel-note:ID`, see `lib/noteUri.js`; their texts come from Satchel and are not saved here.
- `trayShape.js` draws the outline. The controller sends the bar's colour with each `show`. When the bar is see-through, it is the darkest of a few places on the screen, or the lightest under dark text.
- GTK 4 GJS program (`gjs -m`). Reads commands and writes events as JSON lines on stdin/stdout. Holds links to files, and saves dropped images that have no file in `~/.local/share/satchel/shelf/`. Contents survive a restart, in `shelf.json`. Items leave the shelf as copies; originals are never moved. To paste, it only names the items: a window without the focus can't use the clipboard, so the Shell does that.

### shelf/noteEditor.js — `export class NoteEditor`
- `new NoteEditor({_, onSave, onCancel})`; `widget`, `text`, `isBlank`, `focus()`, `paste()`, `clear()`.

### service.js — `export class Service`
- `new Service({store})` exports D-Bus object `/org/gnome/Shell/Extensions/Satchel`, interface `org.gnome.Shell.Extensions.Satchel`, on the Shell's connection, so `prefs.js` can manage Quill entries without touching the files: `ListQuills() -> a(sss)` (id, tag, text), `AddQuill(ss) -> s`, `UpdateQuill(sss)`, `RemoveQuill(s)`, `ClearHistory()`, signal `Changed`. It answers only the owner of `org.gnome.Shell.Extensions`, the process that shows extension settings.

### prefs.js
- Libadwaita pages as listed under Settings in `PLAN.md`.
