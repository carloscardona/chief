import Foundation
import Security

/// Runs Chief's server (the app's own Node and `app/server/index.mjs`, or for a developer build
/// `node … tsx server/index.ts` in the project folder), restarts it if it stops on its own, and
/// stops it cleanly when the app quits.
final class ServerProcess {
    enum Mode { case starting, running, adopted, stopped, failed(String) }

    private(set) var mode: Mode = .stopped { didSet { onChange?() } }
    var onChange: (() -> Void)?

    private var process: Process?
    private var stopping = false
    private var startedAt = Date()
    private var backoff: TimeInterval = 2
    private var log: FileHandle?
    /// A Chief server already running from this project when the app started (e.g. left over after
    /// the app was force-quit): the app takes it over instead of starting a second one.
    private var adoptedPid: pid_t?

    /// The PATH from the user's login shell, so the server finds node, claude, codex and lms.
    private lazy var loginPath: String = {
        // A login shell's PATH (an interactive one can hang without a terminal), plus the PATH the
        // old start-at-login service had saved from Terminal, plus the usual places.
        let home = NSHomeDirectory()
        var parts: [String] = []
        // The app's own Node comes last, so `npm i -g @openai/codex` works without a Node of your own.
        let bundled = Config.isRelease ? (Config.bundledNode as NSString).deletingLastPathComponent : ""
        for source in [shellPath("-lc") ?? "", savedServicePath() ?? "", "\(home)/.local/bin:\(Config.home)/tools/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", bundled] {
            for dir in source.split(separator: ":").map(String.init) where !dir.isEmpty && !parts.contains(dir) { parts.append(dir) }
        }
        return parts.joined(separator: ":")
    }()

    private func savedServicePath() -> String? {
        for f in [Config.launchdPlist, Config.home + "/local.chief.plist.backup"] {
            if let d = NSDictionary(contentsOfFile: f), let env = d["EnvironmentVariables"] as? [String: Any], let p = env["PATH"] as? String { return p }
        }
        return nil
    }

    private func shellPath(_ flags: String) -> String? {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/zsh")
        p.arguments = [flags, "print -r -- $PATH"]
        let out = Pipe()
        p.standardOutput = out
        p.standardError = FileHandle.nullDevice
        // With input left open, an interactive shell waits for it forever.
        p.standardInput = FileHandle.nullDevice
        guard (try? p.run()) != nil else { return nil }
        let deadline = Date().addingTimeInterval(8)
        while p.isRunning && Date() < deadline { usleep(50_000) }
        if p.isRunning { kill(p.processIdentifier, SIGKILL); return nil }
        let text = String(data: out.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        return text.split(separator: "\n").last.map(String.init)?.trimmingCharacters(in: .whitespaces)
    }

    /// Every `name` on the PATH, in PATH order.
    private func whichAll(_ name: String) -> [String] {
        loginPath.split(separator: ":").map { "\($0)/\(name)" }.filter { FileManager.default.isExecutableFile(atPath: $0) }
    }

    /// The app replaces the old start-at-login service. Its plist is kept as a backup in ~/.chief.
    func retireLaunchdService() -> Bool {
        guard FileManager.default.fileExists(atPath: Config.launchdPlist) else { return false }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/launchctl")
        p.arguments = ["bootout", "gui/\(getuid())/\(Config.launchdLabel)"]
        try? p.run()
        p.waitUntilExit()
        let backup = Config.home + "/local.chief.plist.backup"
        try? FileManager.default.removeItem(atPath: backup)
        try? FileManager.default.moveItem(atPath: Config.launchdPlist, toPath: backup)
        return true
    }

    /// Start the server, unless one is already answering (then the app just uses it).
    func ensureRunning(waitForPortFree: Bool = false) {
        if case .running = mode { return }
        mode = .starting
        API.isUp { [weak self] up in
            guard let self else { return }
            if up && !waitForPortFree {
                self.adoptedPid = self.listenerPid()
                // A server the app didn't start has a key the app doesn't know: start it again.
                API.keyWorks { works in
                    if works || self.adoptedPid == nil {
                        self.mode = self.adoptedPid != nil ? .running : .adopted
                        self.watchAdopted()
                    } else {
                        self.stop { self.mode = .stopped; self.launch() }
                    }
                }
                return
            }
            if up {
                // The old service is still letting go of the port.
                DispatchQueue.main.asyncAfter(deadline: .now() + 1) { self.ensureRunning(waitForPortFree: true) }
                return
            }
            self.launch()
        }
    }

    /// What to run: the app's own Node and server, or (developer build) tsx loaded into node itself,
    /// so the server is one process the app can watch and stop.
    private func command() -> (node: String, args: [String])? {
        if Config.isRelease {
            let server = Config.projectDir + "/server/index.mjs"
            guard FileManager.default.isExecutableFile(atPath: Config.bundledNode), FileManager.default.fileExists(atPath: server) else {
                mode = .failed("This copy of Chief is incomplete. Download it again.")
                return nil
            }
            return (Config.bundledNode, ["server/index.mjs"])
        }
        let cli = Config.projectDir + "/node_modules/tsx/dist/esm/index.mjs"
        guard let node = NodePick.choose(whichAll("node")) else { mode = .failed("Couldn’t find node on your PATH."); return nil }
        guard FileManager.default.fileExists(atPath: cli) else { mode = .failed("Couldn’t find Chief in \(Config.projectDir). Run npm install there."); return nil }
        return (node, ["--import", URL(fileURLWithPath: cli).absoluteString, "server/index.ts"])
    }

    private func launch() {
        guard let (node, args) = command() else { return }

        try? FileManager.default.createDirectory(atPath: Config.home + "/logs", withIntermediateDirectories: true)
        if !FileManager.default.fileExists(atPath: Config.logFile) { FileManager.default.createFile(atPath: Config.logFile, contents: nil) }
        log = FileHandle(forWritingAtPath: Config.logFile)
        log?.seekToEndOfFile()

        let p = Process()
        p.executableURL = URL(fileURLWithPath: node)
        p.arguments = args
        p.currentDirectoryURL = URL(fileURLWithPath: Config.projectDir)
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = loginPath
        env["HOME"] = NSHomeDirectory()
        env["PORT"] = String(Config.port)
        // Tells the server the app shows its notifications (no osascript banners, even before it connects).
        env["CHIEF_MAC_APP"] = "1"
        // Its version, for "a new version is available" (the downloaded app has no package.json).
        if let v = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String { env["CHIEF_VERSION"] = v }
        // The downloaded app serves its built interface; a developer build serves from source.
        if Config.isRelease { env["NODE_ENV"] = "production" }
        p.environment = env
        p.standardOutput = log
        p.standardError = log
        // This launch's key, on the server's input: not in its arguments or environment, which
        // other programs on this Mac can read, and not in the log.
        Config.key = Self.makeKey()
        let input = Pipe()
        p.standardInput = input
        p.terminationHandler = { [weak self] proc in
            DispatchQueue.main.async { self?.ended(proc) }
        }
        do {
            try p.run()
        } catch {
            mode = .failed("Couldn’t start Chief: \(error.localizedDescription)")
            return
        }
        input.fileHandleForWriting.write(Data((Config.key + "\n").utf8))
        try? input.fileHandleForWriting.close()
        process = p
        startedAt = Date()
        stopping = false
        waitUntilUp(tries: 60)
    }

    private func waitUntilUp(tries: Int) {
        API.isUp { [weak self] up in
            guard let self, self.process?.isRunning == true else { return }
            if up {
                self.mode = .running
            } else if tries > 0 {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { self.waitUntilUp(tries: tries - 1) }
            }
        }
    }

    private func ended(_ p: Process) {
        guard p === process else { return }
        process = nil
        try? log?.close()
        log = nil
        if stopping { mode = .stopped; return }
        // It stopped by itself: start it again, waiting longer each time it keeps failing.
        if Date().timeIntervalSince(startedAt) > 60 { backoff = 2 }
        mode = .failed("Chief stopped (exit \(p.terminationStatus)); starting it again…")
        let wait = backoff
        backoff = min(backoff * 2, 60)
        DispatchQueue.main.asyncAfter(deadline: .now() + wait) { [weak self] in self?.ensureRunning() }
    }

    /// A taken-over server isn't the app's child, so check on it: if it goes, start our own.
    private func watchAdopted() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in
            guard let self else { return }
            if let pid = self.adoptedPid {
                if kill(pid, 0) == 0 { return self.watchAdopted() }
                self.adoptedPid = nil
                self.mode = .stopped
                self.ensureRunning()
            } else if case .adopted = self.mode {
                API.isUp { up in
                    if up { self.watchAdopted() } else { self.mode = .stopped; self.ensureRunning() }
                }
            }
        }
    }

    /// The process listening on Chief's port, if it's this project's server.
    private func listenerPid() -> pid_t? {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/sbin/lsof")
        p.arguments = ["-nP", "-iTCP:\(Config.port)", "-sTCP:LISTEN", "-t"]
        let out = Pipe()
        p.standardOutput = out
        p.standardError = FileHandle.nullDevice
        guard (try? p.run()) != nil else { return nil }
        p.waitUntilExit()
        let text = String(data: out.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        guard let pid = text.split(separator: "\n").first.flatMap({ pid_t($0) }) else { return nil }
        // Only take over our own server, never something else on the port.
        let ps = Process()
        ps.executableURL = URL(fileURLWithPath: "/bin/ps")
        ps.arguments = ["-o", "command=", "-p", String(pid)]
        let o2 = Pipe()
        ps.standardOutput = o2
        try? ps.run()
        ps.waitUntilExit()
        let cmd = String(data: o2.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        let cwd = Process()
        cwd.executableURL = URL(fileURLWithPath: "/usr/sbin/lsof")
        cwd.arguments = ["-a", "-p", String(pid), "-d", "cwd", "-Fn"]
        let o3 = Pipe()
        cwd.standardOutput = o3
        cwd.standardError = FileHandle.nullDevice
        try? cwd.run()
        cwd.waitUntilExit()
        let dir = String(data: o3.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        let ours = Config.isRelease ? cmd.contains("server/index.mjs") : cmd.contains("server/index.ts")
        return ours && dir.contains("n\(Config.projectDir)") ? pid : nil
    }

    /// Stop the server and wait for it (agents it started are stopped by the server itself).
    func stop(then done: @escaping () -> Void) {
        if process == nil, let pid = adoptedPid {
            adoptedPid = nil
            kill(pid, SIGTERM)
            DispatchQueue.global().async {
                let deadline = Date().addingTimeInterval(8)
                while kill(pid, 0) == 0 && Date() < deadline { usleep(100_000) }
                if kill(pid, 0) == 0 { kill(pid, SIGKILL) }
                DispatchQueue.main.async { self.mode = .stopped; done() }
            }
            return
        }
        guard let p = process, p.isRunning else { mode = .stopped; done(); return }
        stopping = true
        p.terminate()
        let pid = p.processIdentifier
        DispatchQueue.global().async {
            let deadline = Date().addingTimeInterval(8)
            while p.isRunning && Date() < deadline { usleep(100_000) }
            if p.isRunning { kill(pid, SIGKILL) }
            DispatchQueue.main.async { done() }
        }
    }

    func restart() {
        if case .adopted = mode { return }
        stop { [weak self] in
            self?.mode = .stopped
            self?.ensureRunning()
        }
    }

    private static func makeKey() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return Data(bytes).base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    var isOurs: Bool { process?.isRunning == true || adoptedPid != nil }
}
