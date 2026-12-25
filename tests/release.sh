#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
#
# usage: release.sh contents | run
# Makes the files of a release and checks what is in them, or runs the .zip
# files in a private Shell.
set -eu

tests=$(dirname "$(realpath "$0")")
files=$(mktemp -d)
trap 'rm -rf "$files"' EXIT INT TERM
"$tests/../tools/release.sh" "$files" > "$files/log" 2>&1 || { cat "$files/log"; exit 1; }

failures=0
# usage: check NAME COMMAND...
check() {
    name=$1
    shift
    if "$@"; then echo "ok $name"; else echo "FAIL $name"; failures=$((failures + 1)); fi
}

version=$(sed -n "s/^  version: '\(.*\)',$/\1/p" "$tests/../meson.build")
deb=$files/satchel_${version}_all.deb
zip=$files/satchel-$version.shell-extension.zip
store=$files/satchel-$version.store.zip

if [ "$1" = run ]; then
    for file in "$zip" "$store"; do
        "$tests/shell/run.sh" "$tests/shell/lifecycle.js" "$file"
    done
    exit
fi

mkdir "$files/deb" "$files/zip" "$files/store"
dpkg-deb --extract "$deb" "$files/deb"
unzip -q "$zip" -d "$files/zip"
unzip -q "$store" -d "$files/store"
installed=$files/deb/usr/share/gnome-shell/extensions/satchel@a5cension-srt.github.io

shortcuts() {
    gsettings --schemadir "$1/schemas" get org.gnome.shell.extensions.satchel open-clipboard
}
# Without this a setting that the user has changed would be shown.
export GSETTINGS_BACKEND=memory

(cd "$tests/../src/extension" && find . -type f ! -name '*.in' ! -name meson.build | sort) > "$files/expected"
(cd "$files/store" && find . -type f ! -path './schemas/*' ! -name metadata.json | sort) > "$files/found"
check 'every source file is in it, and nothing else' diff "$files/expected" "$files/found"
check 'the package and the .zip file have the same content' diff -r "$installed" "$files/zip"
check 'the version is the same everywhere' test \
    "$(dpkg-deb --field "$deb" Version) $(sed -n 's/.*"version-name": "\(.*\)".*/\1/p' "$files/store/metadata.json")" \
    = "$version $version"
check 'the package names its maintainer' sh -c \
    'dpkg-deb --field "$1" Maintainer | grep -Eq "^[^<]+[^ <] <[^@ ]+@[^@ ]+>$"' sh "$deb"
check 'the store gets no compiled schema' test ! -e "$files/store/schemas/gschemas.compiled"
glib-compile-schemas --strict "$files/store/schemas"
check 'the store gets no preset shortcuts' test "$(shortcuts "$files/store")" = '@as []'
check 'the other files have them' test "$(shortcuts "$files/zip")" = "['<Super>x']"
check 'everyone can read the files of the package' test \
    -z "$(find "$files/deb" ! -perm -a+r -o -type f -perm /a+x)"
check 'the checksums are right' sh -c 'cd "$1" && sha256sum --quiet --check SHA256SUMS' sh "$files"
check 'the changelog has notes for this version' sh -c \
    '"$1/release-notes.sh" "v$2" > /dev/null' sh "$tests/../tools" "$version"
check 'another tag is refused' sh -c \
    '! "$1/release-notes.sh" v999.0.0 2> /dev/null' sh "$tests/../tools"

exit "$failures"
