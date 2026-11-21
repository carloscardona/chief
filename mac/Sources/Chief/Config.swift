import Foundation

/// Where Chief lives on this Mac. A developer build (`npm run mac`) has the project folder in
/// Info.plist and runs the server from source; the downloadable app (`npm run release`) carries
/// Node and the server inside itself (Contents/Resources/node and /app).
enum Config {
    static let devProjectDir: String? = Bundle.main.object(forInfoDictionaryKey: "ChiefProjectDir") as? String
    static var isRelease: Bool { devProjectDir == nil }
    /// The folder the server runs in: the source checkout, or the app's own copy of Chief.
    static let projectDir: String = devProjectDir ?? ((Bundle.main.resourcePath ?? "") + "/app")
    static var bundledNode: String { (Bundle.main.resourcePath ?? "") + "/node/bin/node" }
    static let port: Int = Int(ProcessInfo.processInfo.environment["CHIEF_PORT"] ?? "")
        ?? (Bundle.main.object(forInfoDictionaryKey: "ChiefPort") as? Int) ?? 4477
    static var base: URL { URL(string: "http://127.0.0.1:\(port)")! }
    static let home: String = ProcessInfo.processInfo.environment["CHIEF_HOME"] ?? (NSHomeDirectory() + "/.chief")
    static var logFile: String { home + "/logs/chief.log" }
    /// The old start-at-login service the app replaces.
    static let launchdLabel = "local.chief"
    static var launchdPlist: String { NSHomeDirectory() + "/Library/LaunchAgents/\(launchdLabel).plist" }
}

/// Small calls to Chief's own API (it only accepts JSON from this Mac).
enum API {
    static func post(_ path: String, _ body: [String: Any] = [:], done: ((Data?, Int) -> Void)? = nil) {
        var req = URLRequest(url: Config.base.appendingPathComponent("api").appendingPathComponent(path))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        req.timeoutInterval = 15
        URLSession.shared.dataTask(with: req) { data, res, _ in
            let code = (res as? HTTPURLResponse)?.statusCode ?? 0
            DispatchQueue.main.async { done?(data, code) }
        }.resume()
    }

    /// Whether something answers on Chief's port right now.
    static func isUp(_ done: @escaping (Bool) -> Void) {
        var req = URLRequest(url: Config.base.appendingPathComponent("api/state"))
        req.timeoutInterval = 1.5
        URLSession.shared.dataTask(with: req) { _, res, _ in
            let ok = ((res as? HTTPURLResponse)?.statusCode ?? 0) == 200
            DispatchQueue.main.async { done(ok) }
        }.resume()
    }
}
