#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
#
# Makes the files of a release in dist/:
#   satchel-VERSION.shell-extension.zip   for extensions.gnome.org, which does
#                                         not allow preset clipboard shortcuts
#   satchel_VERSION_all.deb               for Debian and Ubuntu
set -eu

cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

version=$(sed -n "s/^  version: '\(.*\)',$/\1/p" meson.build)
uuid=$(sed -n "s/^uuid = '\(.*\)'$/\1/p" meson.build)
extension=usr/share/gnome-shell/extensions/$uuid
mkdir -p dist

# usage: build NAME DEFAULT_SHORTCUTS
build() {
    meson setup "$work/build-$1" --prefix=/usr -Ddefault_shortcuts="$2" > "$work/log"
    DESTDIR="$work/$1" meson install -C "$work/build-$1" > "$work/log"
}

build store false
zip="$PWD/dist/satchel-$version.shell-extension.zip"
rm -f "$zip"
# The Shell compiles the schema itself when it installs the file.
(cd "$work/store/$extension" && zip -qr -X "$zip" . -x schemas/gschemas.compiled)

build deb true
mkdir -p "$work/deb/DEBIAN" "$work/deb/usr/share/doc/satchel"
cat > "$work/deb/usr/share/doc/satchel/copyright" <<EOF
Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/
Source: https://github.com/A5CENSION-SRT/Satchel

Files: *
Copyright: $(git log --reverse --format='%ad %an' --date=format:%Y | head -n 1)
License: GPL-3.0-or-later
 The full text is in /usr/share/common-licenses/GPL-3.
EOF
cat > "$work/deb/DEBIAN/control" <<EOF
Package: satchel
Version: $version
Architecture: all
Section: gnome
Priority: optional
Maintainer: $(git config user.name | sed 's/ *$//') <$(git config user.email)>
Installed-Size: $(du -sk "$work/deb/usr" | cut -f 1)
Depends: gnome-shell (>= 50), gnome-shell (<< 51~)
Recommends: tesseract-ocr, tesseract-ocr-eng
Homepage: https://github.com/A5CENSION-SRT/Satchel
Description: clipboard, snippets, emoji and a file shelf for GNOME
 One popup for the clipboard history, saved snippets and emoji, and a shelf
 below the top bar for files that are dragged from one place to another.
EOF
find "$work/deb" -type d -exec chmod 755 {} +
find "$work/deb" -type f -exec chmod 644 {} +
dpkg-deb --root-owner-group --build "$work/deb" "dist/satchel_${version}_all.deb" > "$work/log"

ls -l dist
