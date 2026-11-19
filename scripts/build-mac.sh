#!/bin/zsh
# Build Chief's Mac app and install it to ~/Applications/Chief.app. Needs only the Command Line
# Tools (swift), not Xcode. The app is signed for this Mac only (ad-hoc).
set -e
DIR="${0:A:h:h}"
OUT="$DIR/mac/build"
APP="$OUT/Chief.app"
DEST="${CHIEF_APP_DIR:-$HOME/Applications}"
VERSION="$(node -p "require('$DIR/package.json').version" 2>/dev/null || echo 0.1.0)"

echo "Building…"
(cd "$DIR/mac" && swift build -c release 2>&1 | grep -vE '^\[[0-9]+/[0-9]+\]' || true)
BIN="$(cd "$DIR/mac" && swift build -c release --show-bin-path)/Chief"
[[ -x "$BIN" ]] || { echo "Build failed"; exit 1; }

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN" "$APP/Contents/MacOS/Chief"

# Icon, from the web app's 512 px icon.
ICONSET="$OUT/AppIcon.iconset"
rm -rf "$ICONSET"; mkdir -p "$ICONSET"
for s in 16 32 128 256 512; do
  sips -z $s $s "$DIR/public/icon-512.png" --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
  d=$((s * 2)); [[ $d -le 512 ]] && sips -z $d $d "$DIR/public/icon-512.png" --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done
cp "$DIR/public/icon-512.png" "$ICONSET/icon_512x512@2x.png"
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/AppIcon.icns"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>local.chief.app</string>
  <key>CFBundleName</key><string>Chief</string>
  <key>CFBundleDisplayName</key><string>Chief</string>
  <key>CFBundleExecutable</key><string>Chief</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$(date +%Y%m%d%H%M)</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
  <key>ChiefProjectDir</key><string>$DIR</string>
  <key>ChiefPort</key><integer>4477</integer>
</dict>
</plist>
PLIST

codesign --force --deep --sign - "$APP"

mkdir -p "$DEST"
# Replace a running copy cleanly.
if pgrep -f "$DEST/Chief.app/Contents/MacOS/Chief" >/dev/null; then
  echo "Chief is running; quit it from its menu-bar icon, then run this again."
  echo "(Built: $APP)"
  exit 0
fi
rm -rf "$DEST/Chief.app"
cp -R "$APP" "$DEST/Chief.app"
echo "Installed $DEST/Chief.app"
