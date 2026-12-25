#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
#
# usage: release-notes.sh TAG
# Prints what the changelog says about the version of a tag such as v0.1.0.
# Fails when the tag is not the version in meson.build.
set -eu

cd "$(dirname "$0")/.."
version=$(sed -n "s/^  version: '\(.*\)',$/\1/p" meson.build)
if [ "$1" != "v$version" ]; then
    echo "The tag is $1, but meson.build has version $version" >&2
    exit 1
fi
notes=$(awk -v heading="## [$version]" '
    /^## / { inside = index($0, heading) == 1; next }
    inside && !/^\[.*\]: /' CHANGELOG.md)
if [ -z "$notes" ]; then
    echo "CHANGELOG.md has nothing about version $version" >&2
    exit 1
fi
echo "$notes" | sed '/./,$!d'
