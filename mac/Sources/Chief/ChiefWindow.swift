import AppKit
import WebKit

/// Chief's own web screens in a window. Links to other sites open in the browser.
final class ChiefWindow: NSObject, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate {
    let window: NSWindow
    private let web: WKWebView
    var onClose: (() -> Void)?
    private var loadedOnce = false

    override init() {
        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = .default()
        web = WKWebView(frame: .zero, configuration: cfg)
        web.allowsBackForwardNavigationGestures = false
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1320, height: 860),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered, defer: false)
        super.init()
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
        web.load(URLRequest(url: url))
        loadedOnce = true
    }

    func reloadIfNeeded() {
        if !loadedOnce || web.url == nil || web.url?.host != "127.0.0.1" { load() }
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
        let ours = url.host == "127.0.0.1" || url.host == "localhost" || url.scheme == "about" || url.scheme == "data"
        if ours { return decisionHandler(.allow) }
        NSWorkspace.shared.open(url)
        decisionHandler(.cancel)
    }

    // target="_blank" links: open in the browser, or in this window if they're Chief's own.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url {
            if url.host == "127.0.0.1" { web.load(URLRequest(url: url)) } else { NSWorkspace.shared.open(url) }
        }
        return nil
    }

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

    func windowWillClose(_ notification: Notification) {
        onClose?()
    }
}
