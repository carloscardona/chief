import AppKit
import ServiceManagement

/// The menu-bar icon: what Chief is doing, steps waiting for the user, and quick actions.
final class StatusBar: NSObject, NSMenuDelegate {
    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private let menu = NSMenu()
    var summary = Summary.empty { didSet { refresh() } }
    var connected = false { didSet { refresh() } }
    var serverNote = "" { didSet { refresh() } }

    var openChief: ((String?) -> Void)?
    var checkIn: (() -> Void)?
    var restart: (() -> Void)?
    var quit: (() -> Void)?

    override init() {
        super.init()
        menu.delegate = self
        item.menu = menu
        refresh()
    }

    private func symbol(_ name: String) -> NSImage? {
        let img = NSImage(systemSymbolName: name, accessibilityDescription: "Chief")
        img?.isTemplate = true
        return img
    }

    private func refresh() {
        guard let button = item.button else { return }
        let busy = summary.working > 0 || summary.chiefBusy
        button.image = symbol(!connected ? "sparkle.magnifyingglass" : busy ? "sparkles" : "sparkle")
        button.imagePosition = .imageLeading
        let n = summary.approvals.count
        button.attributedTitle = n > 0
            ? NSAttributedString(string: " \(n)", attributes: [.foregroundColor: NSColor.systemRed, .font: NSFont.monospacedDigitSystemFont(ofSize: 12, weight: .semibold)])
            : NSAttributedString(string: "")
        button.toolTip = !connected ? "Chief isn’t running" : n > 0 ? "\(n) waiting for your OK" : busy ? "Chief is working" : "Chief"
    }

    // Built fresh each time it opens, so it's always current.
    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        add("Open Chief", key: "o") { [weak self] in self?.openChief?(nil) }
        menu.addItem(.separator())

        let status: String
        if !connected { status = serverNote.isEmpty ? "Chief isn’t running" : serverNote }
        else if summary.working > 0 { status = "\(summary.working) agent\(summary.working == 1 ? "" : "s") working" + (summary.chiefBusy ? ", Chief thinking" : "") }
        else if summary.chiefBusy { status = "Chief is thinking…" }
        else { status = "All quiet" }
        let s = NSMenuItem(title: status, action: nil, keyEquivalent: "")
        s.isEnabled = false
        menu.addItem(s)

        if !summary.approvals.isEmpty {
            menu.addItem(.separator())
            let head = NSMenuItem(title: "Waiting for your OK", action: nil, keyEquivalent: "")
            head.isEnabled = false
            menu.addItem(head)
            for a in summary.approvals {
                let sub = NSMenu()
                let row = NSMenuItem(title: clip(a.summary) + (a.agent.isEmpty ? "" : " · \(a.agent)"), action: nil, keyEquivalent: "")
                addTo(sub, "Approve") { API.post("approvals/\(a.id)", ["decision": "approve"]) }
                addTo(sub, "Decline") { API.post("approvals/\(a.id)", ["decision": "deny"]) }
                sub.addItem(.separator())
                addTo(sub, "Show in Chief") { [weak self] in self?.openChief?("/?approvals") }
                row.submenu = sub
                menu.addItem(row)
            }
        }

        menu.addItem(.separator())
        add("Check In Now") { [weak self] in self?.checkIn?() }
        add("Restart Chief") { [weak self] in self?.restart?() }
        add("Open Logs") { NSWorkspace.shared.open(URL(fileURLWithPath: Config.logFile)) }
        let login = add("Start at Login") { StatusBar.toggleLogin() }
        login.state = SMAppService.mainApp.status == .enabled ? .on : .off
        menu.addItem(.separator())
        add("Quit Chief", key: "q") { [weak self] in self?.quit?() }
    }

    private func clip(_ s: String, _ n: Int = 60) -> String { s.count > n ? String(s.prefix(n - 1)) + "…" : s }

    @discardableResult
    private func add(_ title: String, key: String = "", _ run: @escaping () -> Void) -> NSMenuItem {
        addTo(menu, title, key: key, run)
    }

    @discardableResult
    private func addTo(_ m: NSMenu, _ title: String, key: String = "", _ run: @escaping () -> Void) -> NSMenuItem {
        let i = NSMenuItem(title: title, action: #selector(Action.fire(_:)), keyEquivalent: key)
        let a = Action(run)
        i.target = a
        i.representedObject = a // keeps the action alive as long as the item
        m.addItem(i)
        return i
    }

    static func toggleLogin() {
        do {
            if SMAppService.mainApp.status == .enabled { try SMAppService.mainApp.unregister() }
            else { try SMAppService.mainApp.register() }
        } catch {
            let a = NSAlert()
            a.messageText = "Couldn’t change Start at Login"
            a.informativeText = error.localizedDescription
            a.runModal()
        }
    }
}

/// A menu item's closure.
final class Action: NSObject {
    private let run: () -> Void
    init(_ run: @escaping () -> Void) { self.run = run }
    @objc func fire(_ sender: Any?) { run() }
}
