import AppKit
import WebKit

/// A web view that remembers the last mouse-down, so a drag that starts on one of Chief's top bars
/// can move the window (the page asks for it right after the click).
final class ChiefWebView: WKWebView {
    private(set) var lastMouseDown: NSEvent?
    override func mouseDown(with event: NSEvent) {
        lastMouseDown = event
        super.mouseDown(with: event)
    }
}

/// Messages from the page, held weakly (WebKit keeps its handlers strongly).
private final class PageMessages: NSObject, WKScriptMessageHandler {
    weak var owner: ChiefWindow?
    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        owner?.pageSaid(message.body)
    }
}

/// Chief's own web screens in a window. Links to other sites open in the browser.
final class ChiefWindow: NSObject, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate {
    let window: NSWindow
    private let web: ChiefWebView
    private let messages = PageMessages()
    var onClose: (() -> Void)?
    private var loadedOnce = false
    private var loadedKey = ""

    override init() {
        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = .default()
        // The page leaves room for the window buttons and marks its top bars as places to drag the window.
        cfg.userContentController.addUserScript(WKUserScript(source: "document.documentElement.classList.add('mac-app')", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        cfg.userContentController.add(messages, name: "chief")
        web = ChiefWebView(frame: .zero, configuration: cfg)
        web.allowsBackForwardNavigationGestures = false
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1320, height: 860),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered, defer: false)
        super.init()
        messages.owner = self
        window.title = "Chief"
        window.titlebarAppearsTransparent = true
        window.minSize = NSSize(width: 760, height: 520)
        window.isReleasedWhenClosed = false
        window.contentView = web
        window.delegate = self
        window.backgroundColor = NSColor(red: 0.043, green: 0.043, blue: 0.051, alpha: 1)
        if !window.setFrameUsingName("ChiefMain") { window.center() }
        window.setFrameAutosaveName("ChiefMain")
        web.navigationDelegate = self
        web.uiDelegate = self
        web.setValue(false, forKey: "drawsBackground")
        showWaiting()
    }

    /// Load Chief (or a page of it, like "/?approvals").
    func load(_ path: String? = nil) {
        var url = Config.base
        if let p = path, let u = URL(string: p, relativeTo: Config.base) { url = u.absoluteURL }
        // The key goes in once; the server keeps it as this page's cookie and takes it out of the address.
        var comps = URLComponents(url: url, resolvingAgainstBaseURL: false)!
        comps.queryItems = (comps.queryItems ?? []) + [URLQueryItem(name: "key", value: Config.key)]
        web.load(URLRequest(url: comps.url ?? url))
        loadedOnce = true
        loadedKey = Config.key
    }

    func reloadIfNeeded() {
        // After a restart the server has a new key, so the page needs it again.
        if !loadedOnce || web.url == nil || web.url?.host != "127.0.0.1" || loadedKey != Config.key { load() }
    }

    func show(_ path: String? = nil) {
        if let p = path { load(p) } else { reloadIfNeeded() }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func showWaiting(_ text: String = "Starting Chief…") {
        let html = """
        <html><body style="background:#0b0b0d;color:#a3a3ad;font:15px -apple-system;display:flex;height:100vh;margin:0;align-items:center;justify-content:center">\(text)</body></html>
        """
        web.loadHTMLString(html, baseURL: nil)
        loadedOnce = false
    }

    // Server not up yet, or restarting: try again in a moment.
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        showWaiting()
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in self?.load() }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.allow) }
        // Anything else opens in the browser (LinkRoute).
        let ours = Self.isChief(url) || url.scheme == "about" || url.scheme == "data"
        // Files (an agent's PDF, an attachment) open in the browser, which can show or save them: in
        // this window there would be no way back to the chat.
        if ours && !Self.isFile(url) { return decisionHandler(.allow) }
        if Self.isFile(url) { openFile(url) } else { NSWorkspace.shared.open(url) }
        decisionHandler(.cancel)
    }

    // target="_blank" links: open in the browser, or in this window if they're Chief's own.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url {
            if Self.isFile(url) { openFile(url) } else if Self.isChief(url) { web.load(URLRequest(url: url)) } else { NSWorkspace.shared.open(url) }
        }
        return nil
    }

    /// The browser doesn't have Chief's key, so the app fetches the file itself (with the key) and
    /// opens the copy with whatever app shows that kind of file.
    private func openFile(_ url: URL) {
        var req = URLRequest(url: url)
        req.setValue(Config.key, forHTTPHeaderField: "X-Chief-Key")
        URLSession.shared.downloadTask(with: req) { tmp, res, _ in
            guard let tmp, (res as? HTTPURLResponse)?.statusCode == 200 else { return }
            let name = res?.suggestedFilename ?? url.lastPathComponent
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent("Chief-\(UUID().uuidString)")
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let dest = dir.appendingPathComponent(name)
            try? FileManager.default.moveItem(at: tmp, to: dest)
            DispatchQueue.main.async { NSWorkspace.shared.open(dest) }
        }.resume()
    }

    /** A file Chief serves (`/api/files?path=…`), not a page of the app. */
    static func isFile(_ url: URL) -> Bool {
        isChief(url) && url.path == "/api/files"
    }

    static func isChief(_ url: URL) -> Bool { LinkRoute.isChief(url, port: Config.port) }

    // The web screens use confirm() and alert().
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let a = NSAlert()
        a.messageText = message
        a.addButton(withTitle: "OK")
        a.addButton(withTitle: "Cancel")
        a.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn) }
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let a = NSAlert()
        a.messageText = message
        a.beginSheetModal(for: window) { _ in completionHandler() }
    }

    // The chat's 📎 (an <input type="file">): WebKit shows no file picker unless the app does.
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.message = "Choose files for Chief"
        panel.prompt = "Attach"
        panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
    }

    /// "drag": the mouse went down on an empty part of a top bar, so move the window with it.
    /// "zoom": a double-click there, which does what the user chose for title bars (zoom or minimize).
    func pageSaid(_ body: Any) {
        guard let type = (body as? [String: Any])?["type"] as? String else { return }
        switch type {
        case "drag":
            // Only for a press that's still held and just happened (event times count from boot).
            guard let down = web.lastMouseDown, NSEvent.pressedMouseButtons & 1 == 1, ProcessInfo.processInfo.systemUptime - down.timestamp < 2 else { return }
            window.performDrag(with: down)
        case "open":
            // The Open button: a project's page, opened in the browser once Chief has it running.
            guard let raw = (body as? [String: Any])?["url"] as? String, let url = URL(string: raw), LinkRoute.mayOpen(url, port: Config.port) else { return }
            NSWorkspace.shared.open(url)
        case "zoom":
            if UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") == "Minimize" { window.miniaturize(nil) } else { window.zoom(nil) }
        default:
            break
        }
    }

    func windowWillClose(_ notification: Notification) {
        onClose?()
    }
}
