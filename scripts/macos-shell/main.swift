// OC Asset Studio — macOS 原生窗口壳（Swift + WKWebView）
//
// 职责（替代 v1.3 的 bash 启动器）：
//   1) 把包内前端同步到共享缓存（合并式：只覆盖同名文件，不删除任何已有文件）
//   2) 后端未在跑时启动后端服务，并写入 studio.pid（保持「停止 OC Asset Studio.command」可用）
//   3) 在自绘 NSWindow 内的 WKWebView 中加载界面 —— 全程不调用系统默认浏览器
//
// v1.4 变更：
//   - v1.3 最后一步是 `open http://127.0.0.1:8788/`（跳默认浏览器）；v1.4 改为原生窗口内嵌显示。

import AppKit
import WebKit

// MARK: - 常量与工具

let cacheRoot = "/Volumes/LQ1000/build-cache.noindex/oc-asset-studio"

func envValue(_ key: String) -> String? {
    if let v = ProcessInfo.processInfo.environment[key], !v.isEmpty { return v }
    return nil
}

let port = envValue("OC_STUDIO_PORT") ?? "8788"
let pageURLString = "http://127.0.0.1:\(port)/"
let probeFile = envValue("OC_STUDIO_PROBE_FILE")
let probeSnapshot = envValue("OC_STUDIO_PROBE_SNAPSHOT")
let probeExit = envValue("OC_STUDIO_PROBE_EXIT") == "1"

/// 资源目录：正常从 .app 启动时是 Contents/Resources
let resourceDir: URL = {
    if let r = Bundle.main.resourceURL { return r }
    let exe = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath()
    return exe.deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("Resources")
}()

func shellQuote(_ s: String) -> String {
    return "'" + s.replacingOccurrences(of: "'", with: "'\\''") + "'"
}

/// 覆盖式复制：先写同目录临时文件再 rename，避免「先删后拷」的空窗
func copyReplacing(src: URL, dst: URL) throws {
    let dir = dst.deletingLastPathComponent()
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let tmp = dir.appendingPathComponent(".\(dst.lastPathComponent).incoming-\(getpid())")
    try? FileManager.default.removeItem(at: tmp)
    try FileManager.default.copyItem(at: src, to: tmp)
    if rename(tmp.path, dst.path) != 0 {
        try? FileManager.default.removeItem(at: tmp)
        try? FileManager.default.removeItem(at: dst)
        try FileManager.default.copyItem(at: src, to: dst)
    }
}

/// 把包内前端同步到共享缓存（合并式，只覆盖同名文件）
func syncDist() -> Bool {
    let src = resourceDir.appendingPathComponent("dist")
    let fm = FileManager.default
    guard fm.fileExists(atPath: src.path) else { return true }
    let dstRoot = URL(fileURLWithPath: cacheRoot).appendingPathComponent("dist")
    do {
        try fm.createDirectory(at: dstRoot.appendingPathComponent("assets"), withIntermediateDirectories: true)
        let srcAssets = src.appendingPathComponent("assets")
        if fm.fileExists(atPath: srcAssets.path) {
            let items = try fm.contentsOfDirectory(at: srcAssets, includingPropertiesForKeys: nil)
            for item in items {
                let vals = try? item.resourceValues(forKeys: [.isRegularFileKey])
                guard vals?.isRegularFile == true else { continue }
                try copyReplacing(src: item, dst: dstRoot.appendingPathComponent("assets").appendingPathComponent(item.lastPathComponent))
            }
        }
        let srcIndex = src.appendingPathComponent("index.html")
        if fm.fileExists(atPath: srcIndex.path) {
            try copyReplacing(src: srcIndex, dst: dstRoot.appendingPathComponent("index.html"))
        }
        return true
    } catch {
        return false
    }
}

/// 端口是否已经在提供 HTTP 服务
func httpReady() -> Bool {
    guard let u = URL(string: pageURLString) else { return false }
    var request = URLRequest(url: u)
    request.httpMethod = "GET"
    request.timeoutInterval = 2
    let sem = DispatchSemaphore(value: 0)
    var ok = false
    let task = URLSession.shared.dataTask(with: request) { _, response, _ in
        if let http = response as? HTTPURLResponse, http.statusCode < 500 { ok = true }
        sem.signal()
    }
    task.resume()
    _ = sem.wait(timeout: .now() + 3)
    task.cancel()
    return ok
}

/// 启动后端服务（不阻塞窗口）；返回进程号
func startBackend() -> Int32? {
    let bin = resourceDir.appendingPathComponent("bin/oc-asset-studio")
    guard FileManager.default.isExecutableFile(atPath: bin.path) else { return nil }
    let logPath = URL(fileURLWithPath: cacheRoot).appendingPathComponent("server.log")
    try? FileManager.default.createDirectory(at: URL(fileURLWithPath: cacheRoot), withIntermediateDirectories: true)

    let cmd = "exec \(shellQuote(bin.path)) >> \(shellQuote(logPath.path)) 2>&1"
    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: "/bin/sh")
    proc.arguments = ["-c", cmd]
    var env = ProcessInfo.processInfo.environment
    env["OC_STUDIO_PORT"] = port
    proc.environment = env
    proc.standardInput = FileHandle.nullDevice
    proc.standardOutput = FileHandle.nullDevice
    proc.standardError = FileHandle.nullDevice
    do {
        try proc.run()
    } catch {
        return nil
    }
    return proc.processIdentifier
}

func writePidFile(_ pid: Int32) {
    let pidPath = URL(fileURLWithPath: cacheRoot).appendingPathComponent("studio.pid")
    try? "".write(to: pidPath, atomically: true, encoding: .utf8)
    try? ("\(pid)\n").write(to: pidPath, atomically: true, encoding: .utf8)
}

// MARK: - 应用代理

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate {
    var window: NSWindow!
    var webView: WKWebView!
    var backendStarted = false
    var backendPID: Int32 = 0
    var usedExistingServer = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        buildMainMenu()
        buildWindow()
        // 启动流程放到后台线程，避免阻塞窗口显示
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            self?.startup()
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { return true }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply { .terminateNow }

    // MARK: 启动流程

    func startup() {
        let syncOK = syncDist()
        var startedPID: Int32? = nil
        var reused = false

        if httpReady() {
            reused = true
        } else {
            startedPID = startBackend()
            if startedPID != nil {
                writePidFile(startedPID!)
            }
            // 最多等约 20 秒
            for _ in 0..<40 {
                if httpReady() { break }
                Thread.sleep(forTimeInterval: 0.5)
            }
        }

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.backendStarted = startedPID != nil
            self.backendPID = startedPID ?? 0
            self.usedExistingServer = reused
            if !syncOK {
                self.showError("前端资源同步到共享缓存失败。\n目录：\(cacheRoot)/dist")
                return
            }
            if !httpReady() {
                self.showError("OC Asset Studio 启动失败：等待 \(port) 端口就绪超时。\n日志：\(cacheRoot)/server.log")
                return
            }
            self.loadPage()
        }
    }

    // MARK: 窗口与加载

    func buildWindow() {
        let rect = NSRect(x: 0, y: 0, width: 1440, height: 900)
        window = NSWindow(contentRect: rect,
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = "OC Asset Studio"
        window.setContentSize(NSSize(width: 1440, height: 900))
        window.minSize = NSSize(width: 960, height: 600)
        window.center()

        let config = WKWebViewConfiguration()
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.autoresizingMask = [.width, .height]

        let container = NSView(frame: rect)
        container.autoresizingMask = [.width, .height]
        container.addSubview(webView)
        webView.frame = container.bounds
        window.contentView = container
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func loadPage() {
        guard let u = URL(string: pageURLString) else { return }
        var request = URLRequest(url: u)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        webView.load(request)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        // 页面加载完成后采集证据（仅在设置了探针环境变量时）
        guard probeFile != nil || probeSnapshot != nil else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in
            self?.collectProbe()
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        showError("界面加载失败：\(error.localizedDescription)")
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        showError("界面加载失败：\(error.localizedDescription)")
    }

    // MARK: 探针（可证口径的取证手段）

    func collectProbe() {
        // 第一步：点开顶栏「显示设置」齿轮面板（0.1.3 功能在原生窗口内的可用性）
        let clickJS = """
        (function () {
          var gear = Array.from(document.querySelectorAll('button')).find(function (b) {
            return (b.getAttribute('title') || '').indexOf('顶栏显示设置') >= 0;
          });
          if (gear) { gear.click(); return 'clicked'; }
          return 'no-gear';
        })();
        """
        webView.evaluateJavaScript(clickJS) { [weak self] _, _ in
            guard let self = self else { return }
            // 第二步：等 React 重绘后再读状态
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.9) {
                let readJS = """
                (function () {
                  var root = document.querySelector('#root');
                  var panel = Array.from(document.querySelectorAll('div')).find(function (d) {
                    var st = getComputedStyle(d);
                    return st.position === 'fixed' && d.querySelector('input[type=checkbox]');
                  });
                  var boxes = panel ? panel.querySelectorAll('input[type=checkbox]') : [];
                  var labels = [];
                  if (panel) {
                    Array.from(boxes).forEach(function (b) {
                      var row = b.closest('label') || b.parentElement;
                      labels.push(((row && row.innerText) || '').trim().slice(0, 30));
                    });
                  }
                  return JSON.stringify({
                    title: document.title,
                    readyState: document.readyState,
                    hasRoot: !!root && root.children.length > 0,
                    buttonCount: document.querySelectorAll('button').length,
                    hasHeader: document.querySelector('header') ? 1 : 0,
                    topbarPanelFound: !!panel,
                    topbarCheckboxCount: boxes.length,
                    topbarLabels: labels,
                    topbarStored: localStorage.getItem('studio_topbar_items'),
                    localStorageWritable: (function () { try { localStorage.setItem('__probe_probe', '1'); localStorage.removeItem('__probe_probe'); return true; } catch (e) { return false; } })(),
                    bodyText: (document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 300),
                    url: location.href
                  });
                })();
                """
                self.webView.evaluateJavaScript(readJS) { [weak self] result, _ in
                    guard let self = self else { return }
                    // 第三步：把面板关回去，避免留下打开状态
                    let closeJS = """
                    (function () {
                      var gear = Array.from(document.querySelectorAll('button')).find(function (b) {
                        return (b.getAttribute('title') || '').indexOf('顶栏显示设置') >= 0;
                      });
                      if (gear) { gear.click(); }
                      return 'closed';
                    })();
                    """
                    self.webView.evaluateJavaScript(closeJS) { _, _ in
                        self.finishProbe(result)
                    }
                }
            }
        }
    }

    func finishProbe(_ result: Any?) {
        var payload: [String: Any] = [:]
        payload["port"] = port
        payload["backendStarted"] = backendStarted
        payload["backendPID"] = Int(backendPID)
        payload["usedExistingServer"] = usedExistingServer
        payload["openedSystemBrowser"] = false
        payload["probeTime"] = ISO8601DateFormatter().string(from: Date())
        if let s = result as? String, let d = s.data(using: .utf8),
           let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any] {
            for (k, v) in obj { payload[k] = v }
        } else {
            payload["pageEvalError"] = "evaluateJavaScript 未返回可解析结果"
        }
        if let path = probeFile {
            if let data = try? JSONSerialization.data(withJSONObject: payload, options: [.prettyPrinted, .sortedKeys]) {
                try? data.write(to: URL(fileURLWithPath: path), options: .atomic)
            }
        }
        if let snapPath = probeSnapshot {
            let cfg = WKSnapshotConfiguration()
            cfg.rect = self.webView.bounds
            self.webView.takeSnapshot(with: cfg) { image, _ in
                if let image = image, let tiff = image.tiffRepresentation,
                   let rep = NSBitmapImageRep(data: tiff),
                   let png = rep.representation(using: .png, properties: [:]) {
                    try? png.write(to: URL(fileURLWithPath: snapPath), options: .atomic)
                }
                if probeExit {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
                        NSApp.terminate(nil)
                    }
                }
            }
        } else if probeExit {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
                NSApp.terminate(nil)
            }
        }
    }

    // MARK: 菜单

    func buildMainMenu() {
        let mainMenu = NSMenu()

        let appMenuItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "关于 OC Asset Studio", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "隐藏 OC Asset Studio", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "退出 OC Asset Studio", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appMenuItem.submenu = appMenu
        mainMenu.addItem(appMenuItem)

        let editMenuItem = NSMenuItem()
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu
        mainMenu.addItem(editMenuItem)

        let viewMenuItem = NSMenuItem()
        let viewMenu = NSMenu(title: "视图")
        let reload = NSMenuItem(title: "重新加载界面", action: #selector(reloadPage(_:)), keyEquivalent: "r")
        reload.target = self
        viewMenu.addItem(reload)
        viewMenuItem.submenu = viewMenu
        mainMenu.addItem(viewMenuItem)

        NSApp.mainMenu = mainMenu
    }

    @objc func reloadPage(_ sender: Any?) {
        loadPage()
    }

    func showError(_ message: String) {
        DispatchQueue.main.async {
            let alert = NSAlert()
            alert.messageText = "OC Asset Studio"
            alert.informativeText = message
            alert.addButton(withTitle: "好")
            alert.runModal()
            NSApp.terminate(nil)
        }
    }
}

// MARK: - 入口

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.run()
