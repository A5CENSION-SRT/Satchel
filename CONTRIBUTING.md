# Contributing to Satchel

Bug reports, ideas and patches are welcome. For anything larger than a fix, open an issue first so we can agree on the approach.

## Set up

You need GNOME Shell 50, Meson 1.1 or newer, Ninja and GJS.

```sh
meson setup build --prefix="$HOME/.local"
meson compile -C build
meson test -C build --num-processes 3 --print-errorlogs
```

Shell tests run in a private headless Shell with its own settings and data, so they don't touch your desktop.

## How the code is organised

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) describes each module and its interface. [docs/PLAN.md](docs/PLAN.md) lists what is planned and what is deliberately left out.

| Folder | Contains | May use |
|---|---|---|
| `src/extension/lib/` | Logic and storage | GLib, Gio and GdkPixbuf only |
| `src/extension/platform/` | Clipboard, pasting, drags, screen capture | Shell and Mutter APIs |
| `src/extension/ui/` | Popup and top bar menu | Shell toolkit |
| `src/extension/shelf/` | Shelf window, a separate process | GTK 4 and libadwaita |

## Code standards

- **One job per module.** Parts get what they need through their constructor and don't reach into each other. Only `extension.js` connects them.
- **Never block the desktop.** Use asynchronous calls only, and don't poll. The one exception is the paster, which waits a few seconds at most for keys to be released.
- **Clean up.** Whatever is created in the constructor is undone in `destroy()`.
- **Fail softly.** When an optional tool is missing, only its feature stops working, and the user is told why.
- **Protect the clipboard.** Never log its contents or send them anywhere.
- **Keep it small.** No unused code, and no abstraction with a single use.
- **Comment little.** Only what a good developer would get wrong without it: a limit of the platform, or what breaks otherwise. One or two lines. If a better name says it, use the name.
- **Name things plainly.** Methods start with a verb, yes/no values read as a question (`isOpen`, `hasCard`), and nothing is abbreviated.
- **Test it.** Logic gets a unit test in `tests/unit/`; behaviour in the Shell gets a test in `tests/shell/`.

## Pull requests

- One change per pull request, with tests and no new warnings in the Shell log.
- Commit subjects are short and in the imperative: "Fix pasting into terminals".
- Add a line to [CHANGELOG.md](CHANGELOG.md) when users will notice the change.
- You must be able to explain every line you submit. extensions.gnome.org requires this too.
