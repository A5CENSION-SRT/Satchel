# Satchel

Clipboard history, saved snippets, emoji and a drag-and-drop shelf for GNOME Shell.

**Status:** project setup only. No features are implemented yet; see [the plan](docs/PLAN.md).

## Requirements

- GNOME Shell 50
- Meson 1.1 or newer, Ninja and `glib-compile-schemas` to build

## Build

```sh
meson setup build --prefix="$HOME/.local"
meson compile -C build
```

For extensions.gnome.org, which forbids default clipboard shortcuts, add
`-Ddefault_shortcuts=false` to the setup command.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

GPL-3.0-or-later. See [LICENSE](LICENSE).
