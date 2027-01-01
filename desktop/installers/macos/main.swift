// Grace macOS application wrapper.
//
// `grace-agent` is a command-line agent; this AppKit shell bundles it inside
// Grace.app so it installs and launches like a regular Mac application. It
// exposes pairing, start/stop control, permission shortcuts and a live log.

import Cocoa

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var window: NSWindow!
    private var serverField: NSTextField!
    private var codeField: NSTextField!
    private var nameField: NSTextField!
    private var statusLabel: NSTextField!
    private var pairButton: NSButton!
    private var startButton: NSButton!
    private var stopButton: NSButton!
    private var logView: NSTextView!

    private var agentProcess: Process?
    private var agentPipe: Pipe?
    private var stopping = false
    private var pairing = false
    private var didAutoStart = false

    private static let clockFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.dateFormat = "HH:mm:ss"
        return formatter
    }()

    private var agentURL: URL {
        let directory = Bundle.main.executableURL?.deletingLastPathComponent()
            ?? URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
        return directory.appendingPathComponent("grace-agent")
    }

    private var version: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        buildMenu()
        buildWindow()
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
        appendLog("Grace Agent \(version)")
        refreshStatus(autoStart: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    func applicationWillTerminate(_ notification: Notification) {
        agentProcess?.terminate()
    }

    private func buildMenu() {
        let mainMenu = NSMenu()
        let appItem = NSMenuItem()
        mainMenu.addItem(appItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "Quit Grace", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        NSApp.mainMenu = mainMenu
    }

    private func makeLabel(_ text: String, _ frame: NSRect, size: CGFloat = 13,
                          weight: NSFont.Weight = .regular, color: NSColor = .labelColor) -> NSTextField {
        let label = NSTextField(labelWithString: text)
        label.frame = frame
        label.font = NSFont.systemFont(ofSize: size, weight: weight)
        label.textColor = color
        return label
    }

    private func makeInput(_ frame: NSRect, _ placeholder: String) -> NSTextField {
        let field = NSTextField(frame: frame)
        field.placeholderString = placeholder
        field.font = NSFont.systemFont(ofSize: 13)
        return field
    }

    private func makeButton(_ title: String, _ frame: NSRect, _ action: Selector) -> NSButton {
        let button = NSButton(title: title, target: self, action: action)
        button.frame = frame
        button.bezelStyle = .rounded
        return button
    }

    private func buildWindow() {
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 560, height: 600),
            styleMask: [.titled, .closable, .miniaturizable],
            backing: .buffered,
            defer: false
        )
        window.title = "Grace"
        window.center()
        let content = window.contentView!

        content.addSubview(makeLabel("Grace", NSRect(x: 20, y: 548, width: 520, height: 32), size: 26, weight: .bold))
        content.addSubview(makeLabel("Remote desktop agent", NSRect(x: 20, y: 526, width: 520, height: 18),
                                     size: 12, color: .secondaryLabelColor))

        statusLabel = makeLabel("Checking pairing status...", NSRect(x: 20, y: 494, width: 520, height: 22),
                                size: 13, weight: .medium)
        content.addSubview(statusLabel)

        content.addSubview(makeLabel("Server", NSRect(x: 20, y: 462, width: 80, height: 20)))
        serverField = makeInput(NSRect(x: 105, y: 458, width: 435, height: 26), "http://192.168.1.10:8790")
        content.addSubview(serverField)

        content.addSubview(makeLabel("Pair code", NSRect(x: 20, y: 428, width: 80, height: 20)))
        codeField = makeInput(NSRect(x: 105, y: 424, width: 180, height: 26), "ABCD-EFGH")
        content.addSubview(codeField)

        content.addSubview(makeLabel("Name", NSRect(x: 300, y: 428, width: 50, height: 20)))
        nameField = makeInput(NSRect(x: 355, y: 424, width: 185, height: 26), "My Mac")
        content.addSubview(nameField)

        pairButton = makeButton("Pair", NSRect(x: 105, y: 382, width: 100, height: 30), #selector(pairClicked))
        content.addSubview(pairButton)
        startButton = makeButton("Start Agent", NSRect(x: 215, y: 382, width: 120, height: 30), #selector(startClicked))
        content.addSubview(startButton)
        stopButton = makeButton("Stop", NSRect(x: 345, y: 382, width: 90, height: 30), #selector(stopClicked))
        content.addSubview(stopButton)

        content.addSubview(makeLabel(
            "Permissions: grant Screen Recording and Accessibility to Grace in System Settings.",
            NSRect(x: 20, y: 344, width: 520, height: 24), size: 11, color: .secondaryLabelColor
        ))
        content.addSubview(makeButton("Screen Recording Settings", NSRect(x: 20, y: 306, width: 230, height: 30),
                                      #selector(openScreenRecording)))
        content.addSubview(makeButton("Accessibility Settings", NSRect(x: 260, y: 306, width: 220, height: 30),
                                      #selector(openAccessibility)))

        let scroll = NSScrollView(frame: NSRect(x: 20, y: 20, width: 520, height: 270))
        scroll.hasVerticalScroller = true
        scroll.borderType = .bezelBorder
        let textView = NSTextView(frame: NSRect(x: 0, y: 0, width: 520, height: 270))
        textView.isEditable = false
        textView.isSelectable = true
        textView.drawsBackground = true
        textView.backgroundColor = .textBackgroundColor
        textView.font = NSFont.monospacedSystemFont(ofSize: 11, weight: .regular)
        textView.autoresizingMask = [.width]
        textView.isVerticallyResizable = true
        textView.textContainer?.widthTracksTextView = true
        textView.minSize = NSSize(width: 0, height: 270)
        textView.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
        scroll.documentView = textView
        logView = textView
        content.addSubview(scroll)

        updateButtons()
    }

    private func runAgent(args: [String], completion: @escaping (Int32, String) -> Void) {
        let process = Process()
        process.executableURL = agentURL
        process.arguments = args
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe
        let executable = agentURL
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                try process.run()
                let data = pipe.fileHandleForReading.readDataToEndOfFile()
                process.waitUntilExit()
                let text = String(data: data, encoding: .utf8) ?? ""
                DispatchQueue.main.async { completion(process.terminationStatus, text) }
            } catch {
                let message = "Failed to run \(executable.path): \(error.localizedDescription)"
                DispatchQueue.main.async { completion(127, message) }
            }
        }
    }

    private func refreshStatus(autoStart: Bool = false) {
        runAgent(args: ["status"]) { [weak self] exitCode, output in
            guard let self = self else { return }
            if exitCode == 0 {
                var server = ""
                for line in output.split(separator: "\n") {
                    let trimmed = String(line).trimmingCharacters(in: .whitespaces)
                    if trimmed.hasPrefix("server:") {
                        server = trimmed.replacingOccurrences(of: "server:", with: "")
                            .trimmingCharacters(in: .whitespaces)
                    }
                }
                self.statusLabel.stringValue = server.isEmpty ? "Paired" : "Paired with \(server)"
                if autoStart && !self.didAutoStart {
                    self.didAutoStart = true
                    self.startAgent()
                }
            } else {
                self.statusLabel.stringValue = "Not paired"
            }
            self.updateButtons()
        }
    }

    private func updateButtons() {
        let running = agentProcess != nil
        pairButton?.isEnabled = !pairing
        startButton?.isEnabled = !running && !pairing
        stopButton?.isEnabled = running
    }

    private func stopAgentAndWait() {
        guard let process = agentProcess else { return }
        stopping = true
        process.terminate()
        process.waitUntilExit()
    }

    private func startAgent() {
        guard agentProcess == nil else { return }
        let process = Process()
        process.executableURL = agentURL
        process.arguments = ["run"]
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe
        pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if data.isEmpty { return }
            let text = String(data: data, encoding: .utf8) ?? ""
            DispatchQueue.main.async { self?.appendLog(text, raw: true) }
        }
        process.terminationHandler = { [weak self] finished in
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.agentPipe?.fileHandleForReading.readabilityHandler = nil
                if self.agentProcess === finished {
                    self.agentProcess = nil
                    self.agentPipe = nil
                    if self.stopping {
                        self.appendLog("Agent stopped.")
                    } else {
                        self.appendLog("Agent exited (code \(finished.terminationStatus)).")
                    }
                    self.stopping = false
                    self.refreshStatus(autoStart: false)
                }
            }
        }
        do {
            try process.run()
            agentProcess = process
            agentPipe = pipe
            stopping = false
            statusLabel.stringValue = "Agent running"
            appendLog("Starting agent ...")
            updateButtons()
        } catch {
            appendLog("Could not start agent: \(error.localizedDescription)")
            statusLabel.stringValue = "Agent failed to start"
            updateButtons()
        }
    }

    @objc private func pairClicked() {
        let server = serverField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        let code = codeField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        var name = nameField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        if name.isEmpty { name = "My Mac" }
        guard !server.isEmpty, !code.isEmpty else {
            appendLog("Enter both the server URL and the pairing code.")
            return
        }
        stopAgentAndWait()
        pairing = true
        updateButtons()
        appendLog("Pairing with \(server) ...")
        runAgent(args: ["pair", "--server", server, "--code", code, "--name", name]) {
            [weak self] exitCode, output in
            guard let self = self else { return }
            self.pairing = false
            let trimmed = output.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty { self.appendLog(trimmed) }
            if exitCode == 0 {
                self.appendLog("Pairing succeeded.")
                self.codeField.stringValue = ""
                self.refreshStatus(autoStart: false)
                self.startAgent()
            } else {
                self.appendLog("Pairing failed (exit code \(exitCode)).")
                self.statusLabel.stringValue = "Pairing failed"
                self.updateButtons()
            }
        }
    }

    @objc private func startClicked() {
        startAgent()
    }

    @objc private func stopClicked() {
        guard let process = agentProcess else { return }
        stopping = true
        appendLog("Stopping agent ...")
        process.terminate()
    }

    @objc private func openScreenRecording() {
        openSettings("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
    }

    @objc private func openAccessibility() {
        openSettings("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
    }

    private func openSettings(_ urlString: String) {
        if let url = URL(string: urlString) {
            NSWorkspace.shared.open(url)
        }
    }

    private func appendLog(_ text: String, raw: Bool = false) {
        guard !text.isEmpty else { return }
        let line: String
        if raw {
            line = text
        } else {
            let time = AppDelegate.clockFormatter.string(from: Date())
            line = "[\(time)] \(text)" + (text.hasSuffix("\n") ? "" : "\n")
        }
        let attributes: [NSAttributedString.Key: Any] = [
            .font: NSFont.monospacedSystemFont(ofSize: 11, weight: .regular)
        ]
        logView.textStorage?.append(NSAttributedString(string: line, attributes: attributes))
        logView.scrollToEndOfDocument(nil)
    }
}

let application = NSApplication.shared
let delegate = AppDelegate()
application.delegate = delegate
application.setActivationPolicy(.regular)
application.run()
