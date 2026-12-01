import Foundation

struct Summary: Decodable, Equatable {
    struct Approval: Decodable, Equatable {
        let id: String
        let summary: String
        let agent: String
    }
    let working: Int
    let chiefBusy: Bool
    let approvals: [Approval]
    static let empty = Summary(working: 0, chiefBusy: false, approvals: [])
}

struct Notice: Decodable {
    let title: String
    let body: String
    let reason: String
    let url: String?
    let approvalId: String?
    /// Whether this Mac should show it, by the desktop notification setting.
    let desktop: Bool?
}

/// Chief's event stream for the app: a short summary whenever it changes, and each notice.
final class EventStream: NSObject, URLSessionDataDelegate {
    var onSummary: ((Summary) -> Void)?
    var onNotice: ((Notice) -> Void)?
    /// Chief was removed (Settings › Safety › Remove Chief): the app does its part and quits.
    var onRemoved: (() -> Void)?
    var onConnected: ((Bool) -> Void)?
    /// Whether the app shows notifications (then the server stops its own banners).
    var notifies = false

    private var session: URLSession!
    private var task: URLSessionDataTask?
    private var buffer = ""
    private(set) var connected = false

    override init() {
        super.init()
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 60 // the server pings every 25 s
        cfg.timeoutIntervalForResource = .infinity
        session = URLSession(configuration: cfg, delegate: self, delegateQueue: .main)
    }

    func connect() {
        task?.cancel()
        buffer = ""
        var comps = URLComponents(url: Config.base.appendingPathComponent("api/stream"), resolvingAgainstBaseURL: false)!
        comps.queryItems = [URLQueryItem(name: "client", value: "mac"), URLQueryItem(name: "notify", value: notifies ? "1" : "0")]
        var req = URLRequest(url: comps.url!)
        req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        req.setValue(Config.key, forHTTPHeaderField: "X-Chief-Key")
        task = session.dataTask(with: req)
        task?.resume()
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        let ok = (response as? HTTPURLResponse)?.statusCode == 200
        setConnected(ok)
        completionHandler(ok ? .allow : .cancel)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        buffer += String(decoding: data, as: UTF8.self)
        while let r = buffer.range(of: "\n\n") {
            let block = String(buffer[..<r.lowerBound])
            buffer = String(buffer[r.upperBound...])
            handle(block)
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard task === self.task else { return }
        setConnected(false)
        // Chief restarting, or not up yet: try again shortly.
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.connect() }
    }

    private func setConnected(_ c: Bool) {
        guard c != connected else { return }
        connected = c
        onConnected?(c)
    }

    private func handle(_ block: String) {
        var event = "message"
        var data = ""
        for line in block.split(separator: "\n", omittingEmptySubsequences: false) {
            if line.hasPrefix("event:") { event = line.dropFirst(6).trimmingCharacters(in: .whitespaces) }
            else if line.hasPrefix("data:") { data += line.dropFirst(5).trimmingCharacters(in: .whitespaces) }
        }
        guard let json = data.data(using: .utf8), !data.isEmpty else { return }
        switch event {
        case "summary": if let s = try? JSONDecoder().decode(Summary.self, from: json) { onSummary?(s) }
        case "notify": if let n = try? JSONDecoder().decode(Notice.self, from: json) { onNotice?(n) }
        case "removed": onRemoved?()
        default: break
        }
    }
}
