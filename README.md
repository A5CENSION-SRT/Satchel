<div align="center">

<img src="src/extension/satchel.svg" alt="" width="112">

# Satchel

**Everything you copy, save and carry around, one shortcut away on GNOME.**

[![Test](https://github.com/A5CENSION-SRT/Satchel/actions/workflows/test.yml/badge.svg)](https://github.com/A5CENSION-SRT/Satchel/actions/workflows/test.yml)
[![GNOME Shell 50](https://img.shields.io/badge/GNOME_Shell-50-4a86cf)](https://extensions.gnome.org/about/)
[![License: GPL-3.0-or-later](https://img.shields.io/badge/license-GPL--3.0--or--later-blue)](LICENSE)

<img src="docs/images/clipboard.png" alt="The clipboard history, with a preview of the selected image" width="812">

</div>

Satchel is a GNOME Shell extension. **Super+X** opens a popup at your text cursor with three things in one search:

- **Clipboard:** everything you copied, with a preview
- **Quill:** text you use again and again, saved under a short name
- **Emoji:** found by what they mean

And under the clock is a **shelf**, where files, images, links and notes wait until you need them. There is no account, no setup and no network access.

## Clipboard

Copy as usual. Satchel keeps text, links, email addresses, phone numbers, colours, images and files, and shows which is which.

- **Preview:** move through the list with the arrow keys, and a card beside it shows the whole text or a large image.
- **Search** by typing, or show one kind with the filter button or a word such as `link:` or `image:`.
- **Paste** with Enter, a click, or Alt+1 to Alt+9. The text goes straight into the app you were in.
- **Pin** what should stay, and undo a deletion for five minutes.

<img src="docs/images/text.png" alt="The clipboard history, with the full text of the selected clip in a card beside it" width="812">

Mark several clips with Shift or Ctrl to paste, copy or remove them together:

<img src="docs/images/several.png" alt="Three marked clips in the list" width="440">

## Quill

Quill is for what you would otherwise type out or look up each time. Save it once under a short name, an alias. Then type a few letters of the name and press Enter to paste all of it.

| Name | What it pastes |
|---|---|
| `address` | 221B Baker Street, London NW1 6XE |
| `email` | alex.morgan@example.com |
| `phone` | +44 20 7946 0958 |
| `meeting` | https://meet.example.org/weekly-planning |
| `signature` | Several lines, with your name, job and address |
| `brand` | #e66100 |

<img src="docs/images/quill.png" alt="Quill entries of different kinds, with a preview of a signature of several lines" width="812">

| Type `add`, press Enter | Make an entry with Ctrl+N |
|:---:|:---:|
| <img src="docs/images/quill-search.png" alt="The letters add find the entry named address" width="400"> | <img src="docs/images/quill-new.png" alt="The form for a new entry, with a name and a value" width="400"> |

To turn something you copied into an entry, select it and press Ctrl+T to name it. The settings list all entries, and can export and import them. Entries are not encrypted, so keep passwords in a password manager.

## Emoji

Press **Super+.** and type what you mean: `love`, `sad` or `party`. The emoji you use most move up. The popup stays open after Enter, so that you can insert several.

<img src="docs/images/emoji.png" alt="Emoji found with the word love" width="440">

## The shelf

Drag something to the top bar, go to another app or workspace, and drag it out again. To look at the shelf, rest the pointer on the clock or push it against the top edge, as with a dock.

<img src="docs/images/shelf.png" alt="The shelf below the clock with a folder, files and a note, two of them selected" width="812">

- Files stay where they are: the shelf only remembers them.
- Click, Ctrl+click and Shift+click select items as in a file manager. Drag, paste or remove them together.
- Text you drop becomes a quick note, which the popup finds too.
- Write a quick note on the shelf, or add what you copied, without dragging anything.
- Ctrl+D in the popup puts a clip on the shelf.

On an empty shelf, **New note** and **Paste from clipboard** put something there right away:

<img src="docs/images/shelf-empty.png" alt="The empty shelf with the buttons New note and Paste from clipboard" width="812">

<img src="docs/images/shelf-note.png" alt="A quick note being written on the shelf" width="812">

## Text from the screen

Copy text that you can't select, such as in a picture, a paused video or a scanned document:

1. Press **Super+Shift+X**.
2. Drag a box around the text.
3. Paste it anywhere with Ctrl+V. It is in the clipboard history too.

[Tesseract](https://github.com/tesseract-ocr/tesseract), a free program that Satchel starts for this, reads the text on your computer. It runs only for the few seconds this takes, and nothing is sent anywhere. It has to be [installed](#tesseract) once. Clear printed text works best.

## More

- **Paste stack:** collect several items, then paste them one by one into a form.
- **Quick notes:** type into the search box and press Ctrl+Enter to keep it.
- **Small actions** for a clip, with Ctrl+K: open a link, format JSON, change case, show a QR code.

## Install

Satchel needs **GNOME Shell 50**, which Ubuntu 26.04 has. Check yours with `gnome-shell --version`.

**1. Install it** in one of these ways:

<details open>
<summary><b>Ubuntu and Debian:</b> the <code>.deb</code> package</summary>

Download it from the [releases](https://github.com/A5CENSION-SRT/Satchel/releases), then:

```sh
sudo apt install ./satchel_*.deb
```

</details>

<details>
<summary><b>Any distribution:</b> the <code>.zip</code> file</summary>

Download it from the [releases](https://github.com/A5CENSION-SRT/Satchel/releases), then:

```sh
gnome-extensions install satchel-*.shell-extension.zip
```

</details>

<details>
<summary><b>From source</b></summary>

This needs Git, Meson 1.1 or newer, Ninja and `glib-compile-schemas`. On Ubuntu: `sudo apt install git meson ninja-build libglib2.0-bin`.

```sh
git clone https://github.com/A5CENSION-SRT/Satchel.git
cd Satchel
meson setup build --prefix="$HOME/.local"
meson install -C build
```

</details>

**2. Log out and in again.** GNOME only finds new extensions when it starts.

**3. Turn it on** in the Extensions app, or with:

```sh
gnome-extensions enable satchel@a5cension-srt.github.io
```

### Tesseract

Only [copying text from the screen](#text-from-the-screen) needs it; everything else works without. The `.deb` package normally installs it along with Satchel. Otherwise:

| Distribution | Command |
|---|---|
| Ubuntu, Debian | `sudo apt install tesseract-ocr` |
| Fedora | `sudo dnf install tesseract` |
| Arch Linux | `sudo pacman -S tesseract tesseract-data-eng` |

English is the default. For another language, install its data, such as `tesseract-ocr-hin` for Hindi on Ubuntu, and choose it in Satchel's settings under **Shelf and Text**.

## Shortcuts

| Keys | |
|---|---|
| **Super+X** | Clipboard |
| **Super+.** | Quill and emoji |
| **Super+Shift+D** | Shelf |
| **Super+Shift+X** | Copy text from the screen |
| **Super+Shift+V** | Paste the next item from the paste stack |

You can change them in the settings, which also tell you when another shortcut uses the same keys. Ubuntu's own emoji picker uses Super+. too, and gets it back when you turn Satchel off.

<details>
<summary>All keys in the popup</summary>

| Keys | |
|---|---|
| Up, Down, Enter | Choose and paste |
| Alt+1 to Alt+9 | Paste one of the first nine |
| Shift+Enter | Paste copied files as their paths |
| Ctrl+C | Only copy |
| Shift+Up, Shift+Down, Ctrl+S, Ctrl+click or Shift+click | Select several, to paste, copy or remove together |
| Left, Right, Tab | Other tabs |
| Enter on an emoji | Insert it and stay open for more; Esc when done, or Shift+Enter for the last one |
| Ctrl+F | Filter, or type `image:`, `link:`, `note:` and so on |
| Ctrl+N, Ctrl+E | New Quill entry, edit it |
| Ctrl+T | Name a clip, which makes it a Quill entry |
| Ctrl+Enter | Keep what you typed as a note |
| Ctrl+P | Pin |
| Alt+Up, Alt+Down | Reorder |
| Delete, Ctrl+Z | Remove, undo |
| Ctrl+Space | Add to the paste stack |
| Ctrl+D | Put on the shelf |
| Ctrl+Shift+Delete | Clear the history, after a question |
| Ctrl+I | Preview and details |
| Ctrl+Q | QR code |
| Ctrl+K | All actions |
| Ctrl++, Ctrl+-, Ctrl+0 | Bigger, smaller, default size |

</details>

<details>
<summary>All keys on the shelf</summary>

| Keys | |
|---|---|
| Arrows, Space | Move, select |
| Ctrl+A | Select everything |
| Enter | Open |
| Ctrl+Enter | Paste into the app behind the shelf |
| Ctrl+C, Ctrl+V | Copy, add from the clipboard |
| Ctrl+N, then Ctrl+Enter | Write a note, save it |
| Delete, Ctrl+Shift+Delete | Remove, remove everything after a question |
| Esc | Close |

</details>

## Settings

Open them from Satchel's menu in the top bar, from the popup with Ctrl and the comma key, or from the Extensions app. Among other things you can choose the size, style and place of the popup, which tabs it has, how much history to keep, and how fast the shelf opens and closes.

## Privacy

- Everything stays on your computer. Satchel makes no network connections and never logs what you copy.
- Copies that a password manager marks as secret are left out.
- **Private mode** in the top bar menu stops recording.
- The history is in `~/.local/share/satchel`, readable only by you, but **not encrypted**.

## Good to know

- Formatted text is pasted as plain text. GNOME Shell lets an extension put back only one format.
- The popup opens at the text cursor when the app reports it, else at the pointer.
- With [Blur my Shell](https://github.com/aunetx/blur-my-shell), the popup and the shelf take on the effect you chose for menus.
- Turn off other clipboard extensions first, as they may use the same keys.

## Problems

This shows what Satchel logs:

```sh
journalctl --user -b -g satchel
```

Please [open an issue](https://github.com/A5CENSION-SRT/Satchel/issues), and leave private text out of it. Report security problems as described in [SECURITY.md](SECURITY.md).

## Remove

| Installed with | Remove with |
|---|---|
| `.deb` package | `sudo apt remove satchel` |
| `.zip` file | `gnome-extensions uninstall satchel@a5cension-srt.github.io` |
| Source | `ninja -C build uninstall` |

Your clips stay until you delete `~/.local/share/satchel`.

## Contributing

Bug reports, ideas and patches are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to build and test Satchel, and [CHANGELOG.md](CHANGELOG.md) lists what changed.

## License

[GPL-3.0-or-later](LICENSE). Tesseract is a separate program with its own license, Apache 2.0.

The background of the screenshots is a changed version of the [Ubuntu 26.04 wallpaper](https://launchpad.net/ubuntu/+source/ubuntu-wallpapers), © Canonical Ltd, under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). The screenshots are under the same license.
