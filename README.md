<img src="src/extension/satchel.svg" alt="" width="96">

# Satchel

One popup for your clipboard, saved snippets and emoji, and a shelf for files you drag, on GNOME.

![The clipboard, with a preview of the selected image](docs/images/clipboard.png)

- **Clipboard:** text, links, email addresses, phone numbers, colours, images and files. Search, pin, name and reorder them, and undo a deletion for five minutes.
- **Quill:** text you type often, such as your address. Give it a name, type a few letters of it, press Enter.
- **Emoji:** type `sad` and get 😭. The ones you use most move up.
- **Shelf:** drag files, images, links or text to the top bar, go elsewhere, and drag them out again, one or several at a time. Point at the clock to open it. Text becomes a quick note.
- **Text from the screen:** draw a box around any text to copy it.
- **More:** quick notes, QR codes, a paste stack for filling in forms, and small actions such as formatting JSON.

![The shelf with six files, flowing out of the top bar](docs/images/shelf.png)

![Quill entries above a grid of emoji](docs/images/picker.png)

## Privacy

Everything stays on your computer. Satchel makes no network connections, answers no other apps, and never logs what you copy. Copies that a password manager marks as secret are left out, and private mode stops recording altogether.

The history is stored in `~/.local/share/satchel`, readable only by you, but **not encrypted**.

## Install

Satchel needs **GNOME Shell 50**, which Ubuntu 26.04 has.

### Ubuntu and Debian package

Download the `.deb` file from the [releases](https://github.com/A5CENSION-SRT/Satchel/releases) and install it:

```sh
sudo apt install ./satchel_*.deb
```

Log out and in again, then turn Satchel on in the Extensions app, or with:

```sh
gnome-extensions enable satchel@a5cension-srt.github.io
```

### Other distributions

Download the `.zip` file from the [releases](https://github.com/A5CENSION-SRT/Satchel/releases) and install it for your user:

```sh
gnome-extensions install satchel-*.shell-extension.zip
```

Then log out and in again, and turn it on as above.

### From source

```sh
sudo apt install meson ninja-build libglib2.0-bin
git clone https://github.com/A5CENSION-SRT/Satchel.git
cd Satchel
meson setup build --prefix="$HOME/.local"
meson install -C build
```

Then log out and in again, and turn it on as above.

### Text from the screen

This one feature needs Tesseract. Everything else works without it.

```sh
sudo apt install tesseract-ocr
```

Other languages come as packages such as `tesseract-ocr-hin`. Choose the language in Satchel's settings.

## Shortcuts

| Keys | |
|---|---|
| Super+X | Clipboard |
| Super+. | Quill and emoji |
| Super+Shift+X | Copy text from the screen |
| Super+Shift+V | Paste the next item from the paste stack |
| Super+Shift+D | Shelf |

They can be changed in the settings. Ubuntu's own emoji picker also uses Super+.; it gets the keys back when you turn Satchel off. Another clipboard extension may use the same keys, so turn it off first.

<details>
<summary>Keys in the popup</summary>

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

## Good to know

- Formatted text is pasted as plain text. GNOME Shell lets an extension put back only one format.
- The popup opens at the text cursor when the app reports it, else at the pointer.
- With [Blur my Shell](https://github.com/aunetx/blur-my-shell), the popup takes on the effect chosen for menus.

## Problems

See what Satchel logs with:

```sh
journalctl --user -b -g satchel
```

Please [open an issue](https://github.com/A5CENSION-SRT/Satchel/issues) and leave private text out of it.

## Remove

Turn Satchel off, then remove the package with `sudo apt remove satchel`, the `.zip` file with `gnome-extensions uninstall satchel@a5cension-srt.github.io`, or an installation from source with `ninja -C build uninstall`. Your clips stay until you delete `~/.local/share/satchel`.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

GPL-3.0-or-later. See [LICENSE](LICENSE).
