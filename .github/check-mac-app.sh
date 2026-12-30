#!/bin/bash
# Installs the app from a disk image into a temporary folder and tests it there.
# Usage: check-mac-app.sh <disk image> <version it should have>
set -euo pipefail
image=$1
version=$2
dir=$(mktemp -d)
trap 'hdiutil detach "$dir/image" -quiet 2> /dev/null || true; rm -rf "$dir"' EXIT

hdiutil attach "$image" -nobrowse -readonly -mountpoint "$dir/image" -quiet
ditto "$dir/image/Dawley.app" "$dir/Dawley.app"
hdiutil detach "$dir/image" -quiet

app=$dir/Dawley.app
value() { /usr/libexec/PlistBuddy -c "Print :$1" "$app/Contents/Info.plist"; }
expect() { [ "$2" = "$3" ] || { echo "$1 is \"$2\", not \"$3\""; exit 1; }; }

# Without a valid signature, macOS calls a downloaded copy damaged and offers no way to open it.
codesign --verify --deep --strict "$app"
expect "The version" "$(value CFBundleShortVersionString)" "$version"
# Permanent, see electron-builder.yml.
expect "The app id" "$(value CFBundleIdentifier)" app.p2p-community.desktop
for arch in arm64 x86_64; do lipo "$app/Contents/MacOS/Dawley" -verify_arch "$arch"; done

node test/installed-ui.js "$app/Contents/MacOS/Dawley"
node test/installed-pictures-ui.js "$app/Contents/MacOS/Dawley"
APP="$app/Contents/MacOS/Dawley" node test/private-ui.js
APP="$app/Contents/MacOS/Dawley" node test/photos-ui.js
# This one replaces what is in the clipboard.
[ -z "${CI:-}" ] || APP="$app/Contents/MacOS/Dawley" node test/captions-ui.js
# This one changes login items and real app data, so only on a machine that is thrown away.
[ -z "${CI:-}" ] || node test/installed-login.js "$app/Contents/MacOS/Dawley"
