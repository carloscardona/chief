#!/usr/bin/env bash
# Points the Homebrew cask (github.com/carloscardona/homebrew-tap, Casks/chief.rb) at a published
# release: downloads that release's Chief-X.Y.Z.dmg, checks it's notarized, and pushes the new
# version and SHA-256 to the tap.
#   scripts/bump-cask.sh          the version in package.json
#   scripts/bump-cask.sh 0.1.43   a given version
set -euo pipefail
DIR="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="${1:-$(node -p "require('$DIR/package.json').version")}"
TAP="${CHIEF_TAP_REPO:-carloscardona/homebrew-tap}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

mkdir "$TMP/dl"
gh release download "v$VERSION" -R carloscardona/chief -p "Chief-$VERSION.dmg" -D "$TMP/dl"
DMG="$TMP/dl/Chief-$VERSION.dmg"
spctl --assess --type open --context context:primary-signature "$DMG" ||
  { echo "Chief-$VERSION.dmg isn't signed and notarized; not updating the cask."; exit 1; }
SHA="$(shasum -a 256 "$DMG" | cut -d' ' -f1)"

gh repo clone "$TAP" "$TMP/tap" -- -q
CASK="$TMP/tap/Casks/chief.rb"
sed -i '' -E "s/^  version \".*\"/  version \"$VERSION\"/; s/^  sha256 \".*\"/  sha256 \"$SHA\"/" "$CASK"
if git -C "$TMP/tap" diff --quiet; then echo "The cask is already at $VERSION."; exit 0; fi
git -C "$TMP/tap" commit -qam "Chief $VERSION"
git -C "$TMP/tap" push -q
echo "Cask now at Chief $VERSION ($SHA)."
