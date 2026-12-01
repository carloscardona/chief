import AppKit
import ServiceManagement
import WebKit

/// Chief's Mac app: runs the server, shows it in a window, and lives in the menu bar.
final class AppDelegate: NSObject, NSApplicationDelegate {
    private let server = ServerProcess()
    private let events = EventStream()
    private let notifications = Notifications()
    private var statusBar: StatusBar!
    private var main: ChiefWindow!
    private var lastApprovals: Set<String> = []
    private var quitting = false
    private var sigterm: DispatchSourceSignal?

    func applicationDidFinishLaunching(_ note: Notification) {
        NSApp.setActivationPolicy(.accessory)
        buildMainMenu()
        // Asked to stop from outside (kill, a script): stop Chief's server first, then exit.
        signal(SIGTERM, SIG_IGN)
        sigterm = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
        sigterm?.setEventHandler { [weak self] in
            self?.quitting = true
            self?.server.stop { exit(0) }
        }
        sigterm?.resume()

        main = ChiefWindow()
        main.onClose = { [weak self] in self?.windowClosed() }

        statusBar = StatusBar()
        statusBar.openChief = { [weak self] path in self?.openWindow(path) }
        statusBar.checkIn = {
            API.post("checkin") { data, _ in
                let r = (try? JSONSerialization.jsonObject(with: data ?? Data())) as? [String: Any]
                if r?["woke"] as? Bool != true, let s = r?["summary"] as? String {
                    let a = NSAlert()
                    a.messageText = "Check-in"
                    a.informativeText = s
                    a.runModal()
                }
            }
        }
        statusBar.restart = { [weak self] in self?.server.restart() }
        statusBar.quit = { NSApp.terminate(nil) }

        server.onChange = { [weak self] in self?.serverChanged() }
        events.onSummary = { [weak self] s in self?.summaryChanged(s) }
        events.onNotice = { [weak self] n in self?.notifications.show(n) }
        events.onRemoved = { [weak self] in self?.removeSelf() }
        events.onConnected = { [weak self] c in
            guard let self else { return }
            self.statusBar.connected = c
            if c { self.main.reloadIfNeeded() }
        }
        notifications.open = { [weak self] path in self?.openWindow(path) }

        // The app replaces the old start-at-login service; first time, turn on Start at Login instead.
        let retired = server.retireLaunchdService()
        let firstRun = !UserDefaults.standard.bool(forKey: "launchedBefore")
        if retired || firstRun {
            try? SMAppService.mainApp.register()
            UserDefaults.standard.set(true, forKey: "launchedBefore")
        }
        server.ensureRunning(waitForPortFree: retired)

        notifications.setup { [weak self] ok in
            guard let self else { return }
            self.events.notifies = ok
            self.events.connect()
        }

        // Opened by hand: show the window. Started at login: stay in the menu bar.
        if !launchedAtLogin() { openWindow(nil) }
    }

    /// Chief was removed from Settings: the server has done its part (agents, phone access, Keychain,
    /// and the data if asked). The app undoes its own: starting at login, its settings and web data,
    /// then moves itself to the Trash and quits.
    private func removeSelf() {
        guard !quitting else { return }
        quitting = true
        try? SMAppService.mainApp.unregister()
        if let id = Bundle.main.bundleIdentifier {
            UserDefaults.standard.removePersistentDomain(forName: id)
            let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?.appendingPathComponent(id)
            if let caches { try? FileManager.default.removeItem(at: caches) }
        }
        let store = WKWebsiteDataStore.default()
        store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) { [weak self] in
            NSWorkspace.shared.recycle([Bundle.main.bundleURL]) { _, _ in
                self?.server.stop { exit(0) }
            }
        }
    }

    private func launchedAtLogin() -> Bool {
        guard let event = NSAppleEventManager.shared().currentAppleEvent else { return false }
        return event.eventID == kAEOpenApplication && event.paramDescriptor(forKeyword: keyAEPropData)?.enumCodeValue == keyAELaunchedAsLogInItem
    }

    private func serverChanged() {
        switch server.mode {
        case .failed(let msg): statusBar.serverNote = msg; main.showWaiting(msg)
        case .starting: statusBar.serverNote = "Starting Chief…"
        case .stopped: statusBar.serverNote = "Chief is stopped"
        case .running, .adopted: statusBar.serverNote = ""; main.reloadIfNeeded()
        }
    }

    private func summaryChanged(_ s: Summary) {
        statusBar.summary = s
        let ids = Set(s.approvals.map(\.id))
        notifications.clear(approvalIds: Array(lastApprovals.subtracting(ids)))
        lastApprovals = ids
        NSApp.dockTile.badgeLabel = ids.isEmpty ? nil : String(ids.count)
    }

    private func openWindow(_ path: String?) {
        NSApp.setActivationPolicy(.regular)
        main.show(path)
    }

    private func windowClosed() {
        // Back to just the menu-bar icon.
        DispatchQueue.main.async { NSApp.setActivationPolicy(.accessory) }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        openWindow(nil)
        return true
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if quitting { return .terminateNow }
        // Logging out, restarting or shutting down: no question, just stop cleanly.
        let reason = NSAppleEventManager.shared().currentAppleEvent?.attributeDescriptor(forKeyword: kAEQuitReason)?.enumCodeValue
        let system = reason == kAELogOut || reason == kAEReallyLogOut || reason == kAEShowRestartDialog || reason == kAERestart || reason == kAEShowShutdownDialog || reason == kAEShutDown
        if server.isOurs && !system {
            NSApp.activate(ignoringOtherApps: true)
            let a = NSAlert()
            a.messageText = "Quit Chief?"
            a.informativeText = "Chief stops until you open it again: running agents are stopped, and schedules and check-ins don’t run. To keep it going, close the window instead; Chief stays in the menu bar."
            a.addButton(withTitle: "Quit")
            a.addButton(withTitle: "Cancel")
            if a.runModal() != .alertFirstButtonReturn { return .terminateCancel }
        }
        quitting = true
        server.stop { NSApp.reply(toApplicationShouldTerminate: true) }
        return .terminateLater
    }

    private func buildMainMenu() {
        let bar = NSMenu()
        let appItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "About Chief", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Hide Chief", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Quit Chief", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        bar.addItem(appItem)

        // Copy, paste and undo in the web screens need these.
        let editItem = NSMenuItem()
        let edit = NSMenu(title: "Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(.separator())
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = edit
        bar.addItem(editItem)

        let viewItem = NSMenuItem()
        let view = NSMenu(title: "View")
        view.addItem(withTitle: "Reload", action: #selector(reloadPage), keyEquivalent: "r").target = self
        viewItem.submenu = view
        bar.addItem(viewItem)

        let winItem = NSMenuItem()
        let win = NSMenu(title: "Window")
        win.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        win.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        winItem.submenu = win
        bar.addItem(winItem)
        NSApp.mainMenu = bar
        NSApp.windowsMenu = win
    }

    @objc private func reloadPage() { main.load() }
}
