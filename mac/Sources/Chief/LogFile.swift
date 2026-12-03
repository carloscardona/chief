import Foundation

enum LogFile {
    /// Opens the server's log for appending, creating it if needed. Every write lands at the
    /// current end of the file, so when the server trims it (server/serverLog.ts empties it in
    /// place) the next line starts at the top instead of after a gap of empty bytes.
    static func open(_ path: String) -> FileHandle? {
        let fd = Darwin.open(path, O_WRONLY | O_APPEND | O_CREAT, 0o644)
        return fd < 0 ? nil : FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    }
}
