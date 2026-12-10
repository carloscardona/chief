#!/bin/zsh
# Build Chief's Mac app. Needs only the Command Line Tools (swift), not Xcode.
#   scripts/build-mac.sh            developer build: runs Chief from this folder, installed to ~/Applications
#   scripts/build-mac.sh --release  the downloadable app: carries its own Node and Chief, packed as
#                                   mac/build/Chief-<version>.dmg (Apple silicon), signed with the
#                                   maintainer's Developer ID and notarized by Apple
# The developer build is signed with the same Developer ID when the keychain has one, so macOS
# knows it as the same app after every rebuild and remembers what you allowed it (such as reading an
# external drive). Without one, or with CHIEF_UNSIGNED=1, it's signed for this Mac only (ad-hoc), and
# macOS asks again after each rebuild.
#
# Signing a release needs, once, on the Mac that builds it:
#   - a "Developer ID Application" certificate with its private key in the login keychain;
#   - notarization credentials saved as a keychain profile:
#       xcrun notarytool store-credentials chief-notary --apple-id <apple id> --team-id <team id>
# CHIEF_SIGN_ID and CHIEF_NOTARY_PROFILE pick others. Without a certificate a release stops, unless
# CHIEF_UNSIGNED=1 (a contributor's own test build: macOS will warn whoever opens it).
set -e
RELEASE=0; [[ "$1" == "--release" ]] && RELEASE=1
SIGN_ID=""
if (( RELEASE )) && [[ -z "$CHIEF_UNSIGNED" ]]; then
  SIGN_ID="${CHIEF_SIGN_ID:-$(security find-identity -v -p codesigning | sed -n 's/.*"\(Developer ID Application: .*\)"$/\1/p' | head -1)}"
  NOTARY="${CHIEF_NOTARY_PROFILE:-chief-notary}"
  [[ -n "$SIGN_ID" ]] || { echo "No Developer ID Application certificate in the keychain, so the release can't be signed. Set CHIEF_UNSIGNED=1 for an unsigned test build."; exit 1; }
  echo "Signing as $SIGN_ID"
fi
# The Node inside the downloadable app: official build, checked against nodejs.org's SHASUMS256.txt.
NODE_VERSION="26.7.0"
NODE_SHA256="7ee659a7768e641bbfd5360940660b8e8fd0052f77488f365562bac522fc15d4"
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

if (( RELEASE )); then
  echo "Building the interface and packing the server…"
  RES="$APP/Contents/Resources"
  (cd "$DIR" && npx vite build --outDir "$RES/app/dist" --emptyOutDir >/dev/null && node scripts/bundle-server.mjs "$RES/app" >/dev/null)
  # The browser for agents (server/browser.ts) runs Playwright MCP as its own process, so it ships
  # as packages next to the server rather than inside the bundle.
  mkdir -p "$RES/app/node_modules/@playwright"
  cp -R "$DIR/node_modules/@playwright/mcp" "$RES/app/node_modules/@playwright/mcp"
  cp -R "$DIR/node_modules/playwright" "$DIR/node_modules/playwright-core" "$RES/app/node_modules/"
  echo "Adding Node $NODE_VERSION…"
  CACHE="$OUT/cache"; TGZ="$CACHE/node-v$NODE_VERSION-darwin-arm64.tar.gz"
  mkdir -p "$CACHE"
  [[ -f "$TGZ" ]] || curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-darwin-arm64.tar.gz" -o "$TGZ"
  if [[ "$(shasum -a 256 "$TGZ" | cut -d' ' -f1)" != "$NODE_SHA256" ]]; then rm -f "$TGZ"; echo "Node download didn't match its checksum; not building."; exit 1; fi
  rm -rf "$CACHE/node"; mkdir -p "$CACHE/node"
  tar -xzf "$TGZ" -C "$CACHE/node" --strip-components 1
  # node itself, plus npm (the setup screen installs Codex with it). No headers or docs.
  mkdir -p "$RES/node/bin" "$RES/node/lib"
  cp "$CACHE/node/bin/node" "$RES/node/bin/node"
  cp -R "$CACHE/node/lib/node_modules" "$RES/node/lib/node_modules"
  ln -s ../lib/node_modules/npm/bin/npm-cli.js "$RES/node/bin/npm"
  ln -s ../lib/node_modules/npm/bin/npx-cli.js "$RES/node/bin/npx"
  cp "$CACHE/node/LICENSE" "$RES/node/LICENSE"
  DEVKEY=""
else
  DEVKEY="<key>ChiefProjectDir</key><string>$DIR</string>"
fi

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
  $DEVKEY
  <key>ChiefPort</key><integer>4477</integer>
</dict>
</plist>
PLIST

if [[ -n "$SIGN_ID" ]]; then
  # Inside out, every program with the hardened runtime and a secure timestamp (notarization needs
  # both): the Node and any other binary under Resources first, then the app itself.
  find "$APP/Contents/Resources" -type f \( -perm +111 -o -name "*.node" -o -name "*.dylib" \) | while read -r f; do
    file -b "$f" | grep -q Mach-O || continue
    ent=(); [[ "$f" == */node/bin/node ]] && ent=(--entitlements "$DIR/mac/node.entitlements")
    codesign --force --options runtime --timestamp $ent --sign "$SIGN_ID" "$f"
  done
  codesign --force --options runtime --timestamp --sign "$SIGN_ID" "$APP"
  codesign --verify --strict --deep "$APP"
else
  DEV_ID=""
  [[ -z "$CHIEF_UNSIGNED" ]] && DEV_ID="${CHIEF_SIGN_ID:-$(security find-identity -v -p codesigning | sed -n 's/.*"\(Developer ID Application: .*\)"$/\1/p' | head -1)}"
  # No secure timestamp here: a developer build shouldn't wait on Apple's timestamp server.
  if [[ -n "$DEV_ID" ]] && ERR=$(codesign --force --deep --timestamp=none --sign "$DEV_ID" "$APP" 2>&1); then
    echo "Signed as $DEV_ID"
  else
    [[ -n "$DEV_ID" ]] && echo "Developer ID signing failed ($(echo "$ERR" | tail -1)), signed for this Mac only"
    codesign --force --deep --sign - "$APP"
  fi
fi

if (( RELEASE )); then
  DMG="$OUT/Chief-$VERSION.dmg"
  STAGE="$OUT/dmg"
  rm -rf "$STAGE" "$DMG"; mkdir -p "$STAGE"
  cp -R "$APP" "$STAGE/Chief.app"
  ln -s /Applications "$STAGE/Applications"
  hdiutil create -volname "Chief" -srcfolder "$STAGE" -fs HFS+ -format UDZO -ov "$DMG" >/dev/null
  rm -rf "$STAGE"
  if [[ -n "$SIGN_ID" ]]; then
    codesign --force --timestamp --sign "$SIGN_ID" "$DMG"
    echo "Sending to Apple for notarization (usually a few minutes)…"
    LOG="$OUT/notarize.log"
    xcrun notarytool submit "$DMG" --keychain-profile "$NOTARY" --wait | tee "$LOG"
    grep -q "status: Accepted" "$LOG" || { echo "Apple didn't accept it. Details: xcrun notarytool log <id above> --keychain-profile $NOTARY"; exit 1; }
    xcrun stapler staple "$DMG"
    # What a downloader's Mac checks: the disk image and the app inside it.
    spctl --assess --type open --context context:primary-signature "$DMG"
    spctl --assess --type execute "$APP"
    echo "Signed and notarized."
  else
    echo "Not signed: macOS will warn whoever opens it."
  fi
  echo "Built $DMG ($(du -h "$DMG" | cut -f1))"
  exit 0
fi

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
