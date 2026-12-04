import Foundation

/// Where a link clicked in Chief's window goes. Only Chief's own address (this Mac, Chief's port)
/// stays in the window. Everything else opens in the browser, pages an agent built and runs on
/// another port of this Mac included: in the window such a page would replace Chief, and a failed
/// load would show "Starting Chief…".
enum LinkRoute {
    static func isChief(_ url: URL, port: Int) -> Bool {
        url.scheme == "http" && (url.host == "127.0.0.1" || url.host == "localhost") && url.port == port
    }

    /// What the Open button may send to the browser: a web address that isn't Chief's own.
    static func mayOpen(_ url: URL, port: Int) -> Bool {
        (url.scheme == "http" || url.scheme == "https") && url.host != nil && !isChief(url, port: port)
    }
}
