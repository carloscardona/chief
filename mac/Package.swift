// swift-tools-version:5.9
// Chief's Mac app: a window, a menu-bar icon and notifications around Chief's local server.
// Build and install with `npm run mac` (scripts/build-mac.sh); no Xcode needed.
import PackageDescription

let package = Package(
    name: "Chief",
    platforms: [.macOS(.v13)],
    targets: [
        .executableTarget(name: "Chief", path: "Sources/Chief")
    ]
)
