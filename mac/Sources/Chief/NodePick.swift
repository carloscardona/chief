import Foundation

/// Which `node` a developer build runs the server with. Each rebuild of the app gets a new
/// signature, and macOS then holds any program the app starts from an external drive until it's
/// asked again whether Chief may use that drive (a question that may never show). So a node on this
/// Mac's own disk is preferred; one on an external drive is used only when there's no other.
enum NodePick {
    /// The first candidate (in PATH order) that's on this Mac's own disk, else the first one.
    static func choose(_ candidates: [String], external: (String) -> Bool = isExternal) -> String? {
        candidates.first { !external($0) } ?? candidates.first
    }

    /// Whether the file (after following links) lives on a drive other than this Mac's own.
    static func isExternal(_ path: String) -> Bool {
        let real = URL(fileURLWithPath: path).resolvingSymlinksInPath()
        guard let v = try? real.resourceValues(forKeys: [.volumeIsInternalKey, .volumeIsRemovableKey]) else { return false }
        return v.volumeIsInternal == false || v.volumeIsRemovable == true
    }
}
