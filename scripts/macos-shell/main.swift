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

func envValue(_ key: String) -> String? {
    if let v = ProcessInfo.processInfo.environment[key], !v.isEmpty { return v }
    return nil
}

/// 共享缓存根目录。正常运行时固定为 LQ1000 上的共享缓存；
/// 测试实例可用 OC_STUDIO_CACHE_ROOT 指到别处，避免覆盖业主正在使用的共享 dist / studio.pid。
let cacheRoot = envValue("OC_STUDIO_CACHE_ROOT") ?? "/Volumes/LQ1000/build-cache.noindex/oc-asset-studio"

let port = envValue("OC_STUDIO_PORT") ?? "8788"
/// 附加到页面 URL 的查询串（测试用，可选），例如 dualpane=/路径A|/路径B
/// 这里做一次百分号编码，避免路径里的特殊字符让 URL 解析失败。
let urlQueryRaw = envValue("OC_STUDIO_URL_QUERY") ?? ""
let urlQuery = urlQueryRaw.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? ""
let pageURLString = "http://127.0.0.1:\(port)/" + (urlQuery.isEmpty ? "" : "?\(urlQuery)")
/// 后端自身的只读接口，用来确认「应答的确实是本程序的后端」
let summaryURLString = "http://127.0.0.1:\(port)/api/summary"
let probeFile = envValue("OC_STUDIO_PROBE_FILE")
let probeSnapshot = envValue("OC_STUDIO_PROBE_SNAPSHOT")
let probeExit = envValue("OC_STUDIO_PROBE_EXIT") == "1"
/// 探针「实时采集」时长（秒）。>0 时会周期性把页面内的拖放事件、导出把手位置等写进探针文件。
let probeLiveSeconds = Double(envValue("OC_STUDIO_PROBE_LIVE_SECONDS") ?? "0") ?? 0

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

/// 字节流拷贝：读写文件内容，不走任何「同卷克隆」快路径。
///
/// 为什么不用 FileManager.copyItem：它内部调用 copyfile()，当源与目标在同一卷上时
/// 会尝试 clonefileat() 做写时复制克隆。实测在「由 open(LaunchServices) 启动的进程 +
/// 源与目标同卷」这一组合下会永久阻塞在 clonefileat（进程栈两次采样相隔数分钟完全不变），
/// 结果是 syncDist() 永远返回不了，后端永远起不来，界面只显示
/// 「界面加载失败：Could not connect to the server.」。终端直跑与 cp 都不触发，
/// 只有这个组合会。改成自己读写字节，彻底不进入克隆分支。
///
/// 2026-12-08 补充：改成纯 POSIX open/read/write 之后，又发现 Foundation 的写文件
/// 路径在「USB 外接 APFS 卷（/Volumes/LQ1000）+ 由 open(LaunchServices) 启动的进程」
/// 这一组合下会永久阻塞：栈稳定停在
/// copyBytes → specialized writeToFileAux → openat（两次采样相隔数分钟完全不变），
/// 同样表现为 syncDist() 永不返回、后端永不启动、界面报「Could not connect to the server」。
/// 同一目录用 POSIX 直接 open/write 仅需 0.01s，故本函数完全不使用 Foundation 的
/// FileHandle / FileManager.createFile 写路径，只用 Darwin.* 系统调用。
func copyBytes(src: URL, dst: URL) throws {
    let inFD = Darwin.open(src.path, O_RDONLY)
    guard inFD >= 0 else {
        throw NSError(domain: "copyBytes", code: Int(errno), userInfo: [NSFilePathErrorKey: src.path])
    }
    defer { Darwin.close(inFD) }

    let outFD = Darwin.open(dst.path, O_WRONLY | O_CREAT | O_TRUNC, 0o644)
    guard outFD >= 0 else {
        throw NSError(domain: "copyBytes", code: Int(errno), userInfo: [NSFilePathErrorKey: dst.path])
    }
    defer { Darwin.close(outFD) }

    var buffer = [UInt8](repeating: 0, count: 1 << 20)
    while true {
        let n = buffer.withUnsafeMutableBytes { raw -> Int in
            Darwin.read(inFD, raw.baseAddress, 1 << 20)
        }
        if n < 0 {
            if errno == EINTR { continue }
            throw NSError(domain: "copyBytes", code: Int(errno), userInfo: [NSFilePathErrorKey: src.path])
        }
        if n == 0 { break }
        var written = 0
        while written < n {
            let w = buffer.withUnsafeBytes { raw -> Int in
                Darwin.write(outFD, raw.baseAddress!.advanced(by: written), n - written)
            }
            if w < 0 {
                if errno == EINTR { continue }
                throw NSError(domain: "copyBytes", code: Int(errno), userInfo: [NSFilePathErrorKey: dst.path])
            }
            written += w
        }
    }
}

/// 覆盖式复制：先写同目录临时文件再 rename，避免「先删后拷」的空窗
func copyReplacing(src: URL, dst: URL) throws {
    let dir = dst.deletingLastPathComponent()
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let tmp = dir.appendingPathComponent(".\(dst.lastPathComponent).incoming-\(getpid())")
    _ = unlink(tmp.path)
    try copyBytes(src: src, dst: tmp)
    if rename(tmp.path, dst.path) != 0 {
        _ = unlink(tmp.path)
        _ = unlink(dst.path)
        try copyBytes(src: src, dst: dst)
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

/// 127.0.0.1:port 上是否有进程在监听。
///
/// 刻意不用 HTTP 探测来判断「后端是否在跑」：URLCache 会把上一次后端在线时的
/// index.html 缓存下来，之后即使端口上根本没有服务，URLSession 也会直接回一份
/// 缓存响应（HTTP 200 + 旧正文）。壳据此以为「后端已经在跑」而跳过启动步骤，
/// 界面最终显示「界面加载失败：Could not connect to the server.」。
/// 直接做一次 TCP 连接，既不受 URLCache 影响，也不受系统代理与 ATS 影响。
func tcpPortOpen() -> Bool {
    guard let portNumber = UInt16(port) else { return false }
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    guard fd >= 0 else { return false }
    defer { close(fd) }

    var addr = sockaddr_in()
    addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    addr.sin_family = sa_family_t(AF_INET)
    addr.sin_port = portNumber.bigEndian
    addr.sin_addr.s_addr = inet_addr("127.0.0.1")

    // 非阻塞连接，避免探测本身卡住
    let flags = fcntl(fd, F_GETFL, 0)
    if flags >= 0 { _ = fcntl(fd, F_SETFL, flags | O_NONBLOCK) }

    let rc = withUnsafePointer(to: &addr) { ptr -> Int32 in
        ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
            connect(fd, sa, socklen_t(MemoryLayout<sockaddr_in>.size))
        }
    }
    if rc == 0 { return true }
    if errno == EINPROGRESS {
        var pfd = pollfd(fd: fd, events: Int16(POLLOUT), revents: 0)
        let n = poll(&pfd, 1, 1000)
        if n > 0 {
            var soErr: Int32 = 0
            var len = socklen_t(MemoryLayout<Int32>.size)
            getsockopt(fd, SOL_SOCKET, SO_ERROR, &soErr, &len)
            return soErr == 0
        }
    }
    return false
}

/// 后端是否真的在提供本程序的服务。
///
/// 判定分两层：先看端口有没有人监听（排除缓存造成的假阳性），
/// 再用「禁用缓存」的请求打一次后端接口确认应答的确实是本服务。
func backendReachable() -> Bool {
    guard tcpPortOpen() else { return false }
    guard let u = URL(string: summaryURLString) else { return false }
    var request = URLRequest(url: u)
    request.httpMethod = "GET"
    request.timeoutInterval = 2
    // 关键：禁用本地缓存，否则又会被上一次的缓存响应骗过去
    request.cachePolicy = .reloadIgnoringLocalCacheData
    let sem = DispatchSemaphore(value: 0)
    var ok = false
    let task = URLSession.shared.dataTask(with: request) { _, response, _ in
        if let http = response as? HTTPURLResponse, http.statusCode == 200 { ok = true }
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

// MARK: - 拖放（v1.6）
//
// 浏览器侧的 HTML5 拖放拿不到磁盘路径，也无法把文件真正放到访达，
// 因此拖入 / 拖出都必须由原生层接管：
//   拖入：WKWebView 子类在 draggingEntered/draggingUpdated 里命中 fileURL 时原生返回 .copy，
//         performDragOperation 取出真实路径 → evaluateJavaScript 交给页面 → 页面调用导入接口。
//   拖出：页面在「导出把手」上 mousedown → postMessage 告知原生要导出的路径 →
//         原生在下一次 mouseDragged 里发起真正的 NSDraggingSession（访达才会落盘真文件）。
//
// 实测要点（来自 v1.6 前置实验）：
//   - 必须在真实的 mouseDragged 事件派发中发起 beginDraggingSession；
//     在脚本消息回调里直接发起会被访达以 op=0 拒绝。
//   - draggingEntered 与 draggingUpdated 必须返回同一策略，否则拖放中途被拒。
//   - NSDraggingItem 的 pasteboardWriter 必须传 NSURL（Swift URL 不符 NSPasteboardWriting）。
//   - 拖出前必须校验路径存在性，否则 AppKit 抛 NSGenericException（0 items on the pasteboard）。
//   - NSView 不实现 draggingEnded，override 时不得转发 super。

/// 原生拖出来源
final class StudioDragSource: NSObject, NSDraggingSource {
    func draggingSession(_ session: NSDraggingSession,
                         sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
        return .copy
    }
    func draggingSession(_ session: NSDraggingSession,
                         endedAt point: NSPoint,
                         operation: NSDragOperation) {
        NSLog("OCAssetStudio: drag-out ended, operation=\(operation.rawValue)")
    }
}

/// 页面 → 原生的脚本消息通道
final class StudioScriptHandler: NSObject, WKScriptMessageHandler {
    var onMessage: (([String: Any]) -> Void)?
    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any] else { return }
        onMessage?(body)
    }
}

/// 支持「访达 → 程序」拖入 与 「程序 → 访达」拖出的 WKWebView 子类
final class StudioWebView: WKWebView {
    /// 拖入回调：真实磁盘路径数组（可能包含文件夹）
    var onDropFiles: (([String]) -> Void)?
    /// 拖放悬停状态回调（true=有文件拖到窗口上）
    var onDragHover: ((Bool) -> Void)?

    /// 待导出的文件路径（页面通过脚本消息告知；非空表示下一次 mouseDragged 里发起原生拖出）
    private var pendingExportPaths: [String] = []
    private var dragSource: StudioDragSource?
    private var hoverActive = false
    /// 左键是否按下（用来判断脚本消息是不是「当前这次按压」发出来的）
    private var mouseIsDown = false

    /// 从拖放剪贴板里读出真实文件 URL（只保留磁盘上确实存在的）
    private func fileURLs(from sender: any NSDraggingInfo) -> [URL] {
        let urls = sender.draggingPasteboard.readObjects(
            forClasses: [NSURL.self],
            options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
        let fm = FileManager.default
        return urls.filter { fm.fileExists(atPath: $0.path) }
    }

    private func setHover(_ active: Bool) {
        guard hoverActive != active else { return }
        hoverActive = active
        onDragHover?(active)
    }

    // MARK: 拖入

    override func draggingEntered(_ sender: (any NSDraggingInfo)?) -> NSDragOperation {
        guard let sender = sender else { return [] }
        if !fileURLs(from: sender).isEmpty {
            setHover(true)
            return .copy
        }
        return super.draggingEntered(sender)
    }

    override func draggingUpdated(_ sender: (any NSDraggingInfo)?) -> NSDragOperation {
        guard let sender = sender else { return [] }
        // 必须与 draggingEntered 同策略，否则 super 返回 none，拖放会在中途被拒
        if !fileURLs(from: sender).isEmpty {
            setHover(true)
            return .copy
        }
        return super.draggingUpdated(sender)
    }

    override func performDragOperation(_ sender: (any NSDraggingInfo)?) -> Bool {
        guard let sender = sender else { return false }
        let urls = fileURLs(from: sender)
        if !urls.isEmpty {
            setHover(false)
            onDropFiles?(urls.map { $0.path })
            return true
        }
        return super.performDragOperation(sender)
    }

    override func draggingExited(_ sender: (any NSDraggingInfo)?) {
        setHover(false)
        super.draggingExited(sender)
    }

    override func prepareForDragOperation(_ sender: (any NSDraggingInfo)?) -> Bool {
        guard let sender = sender else { return false }
        // 只在「确实是文件拖入」时放行；否则交给 WebKit 自己的 HTML5 拖放检查
        // （否则页面内部的素材拖放会被这里无条件接管）
        if !fileURLs(from: sender).isEmpty { return true }
        return super.prepareForDragOperation(sender)
    }

    override func concludeDragOperation(_ sender: (any NSDraggingInfo)?) {
        setHover(false)
        super.concludeDragOperation(sender)
    }

    // MARK: 拖出

    /// 页面告知「接下来要导出这些路径」
    func requestExport(paths: [String]) {
        // 页面消息是异步到达的：如果左键已经松开（例如只是点了一下），
        // 这条请求已经过期，直接丢弃，否则会劫持下一次拖拽。
        guard mouseIsDown else {
            NSLog("OCAssetStudio: export request ignored (mouse not down), paths=\(paths.count)")
            return
        }
        let fm = FileManager.default
        var seen = Set<String>()
        var valid: [String] = []
        for raw in paths {
            let p = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !p.isEmpty, !seen.contains(p) else { continue }
            seen.insert(p)
            var isDir: ObjCBool = false
            if fm.fileExists(atPath: p, isDirectory: &isDir), !isDir.boolValue {
                valid.append(p)
            }
        }
        pendingExportPaths = valid
        NSLog("OCAssetStudio: export requested, valid=\(valid.count)/\(paths.count)")
    }

    override func mouseDown(with event: NSEvent) {
        mouseIsDown = true
        // 清掉上一轮的残留状态；页面 mousedown 触发的脚本消息会在此之后到达
        pendingExportPaths = []
        super.mouseDown(with: event)
    }

    override func mouseDragged(with event: NSEvent) {
        if !pendingExportPaths.isEmpty {
            let paths = pendingExportPaths
            pendingExportPaths = []
            let src = StudioDragSource()
            dragSource = src
            var items: [NSDraggingItem] = []
            for p in paths {
                let item = NSDraggingItem(pasteboardWriter: NSURL(fileURLWithPath: p))
                item.draggingFrame = NSRect(x: 0, y: 0, width: 96, height: 96)
                items.append(item)
            }
            if !items.isEmpty {
                NSLog("OCAssetStudio: beginDraggingSession paths=\(paths)")
                beginDraggingSession(with: items, event: event, source: src)
                mouseIsDown = false
                return
            }
            NSLog("OCAssetStudio: export aborted, no valid items")
        }
        super.mouseDragged(with: event)
    }

    override func mouseUp(with event: NSEvent) {
        // 只点击不拖动时不要留下残留，否则后续拖拽会被劫持
        pendingExportPaths = []
        mouseIsDown = false
        super.mouseUp(with: event)
    }
}

// MARK: - 应用代理

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
    var window: NSWindow!
    var webView: StudioWebView!
    let scriptHandler = StudioScriptHandler()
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

        if backendReachable() {
            reused = true
        } else {
            startedPID = startBackend()
            if startedPID != nil {
                writePidFile(startedPID!)
            }
            // 最多等约 20 秒
            for _ in 0..<40 {
                if backendReachable() { break }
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
            if !backendReachable() {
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
        config.userContentController.add(scriptHandler, name: "studio")
        webView = StudioWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        // v1.9：必须设置 uiDelegate。WKWebView 在没有 uiDelegate 时会**静默丢弃**页面里的
        // window.alert / window.confirm / window.prompt —— 不弹窗、不报错，confirm 直接返回 false、
        // prompt 直接返回 null。所有带二次确认的按钮（尤其「移入待删除区」）都会表现为「点了没反应」。
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.autoresizingMask = [.width, .height]
        // 拖入必须注册在 view 上（registerForDraggedTypes 是 NSView 级方法）
        webView.registerForDraggedTypes([.fileURL])
        wireDragChannels()

        let container = NSView(frame: rect)
        container.autoresizingMask = [.width, .height]
        container.addSubview(webView)
        webView.frame = container.bounds
        window.contentView = container
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    // MARK: 拖放通道接线

    /// 页面 → 原生：脚本消息（export-begin）
    func wireDragChannels() {
        scriptHandler.onMessage = { [weak self] body in
            guard let self = self else { return }
            let type = body["type"] as? String ?? ""
            if type == "export-begin" {
                let paths = body["paths"] as? [String] ?? []
                self.webView.requestExport(paths: paths)
            }
        }
        // 原生 → 页面：拖入的真实磁盘路径
        webView.onDropFiles = { [weak self] paths in
            self?.sendToPage(type: "drop-files", paths: paths)
        }
        // 原生 → 页面：拖放悬停提示
        webView.onDragHover = { [weak self] active in
            self?.sendToPage(type: "drag-hover", paths: [], flag: active)
        }
    }

    /// 把消息交给页面（window.__studioNative）
    func sendToPage(type: String, paths: [String], flag: Bool? = nil, attempt: Int = 0) {
        var payload: [String: Any] = ["type": type]
        if !paths.isEmpty { payload["paths"] = paths }
        if let f = flag { payload["active"] = f }
        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
              let json = String(data: data, encoding: .utf8) else { return }
        // 返回 1 表示页面已注册 handler；页面刚加载完时 __studioNative 可能还没挂上，短暂重试
        let js = "(function(){ if (typeof window.__studioNative === 'function') { window.__studioNative(\(json)); return 1; } return 0; })();"
        webView.evaluateJavaScript(js) { result, _ in
            let ok = (result as? Int) == 1 || (result as? Bool) == true
            if !ok && attempt < 4 {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
                    self?.sendToPage(type: type, paths: paths, flag: flag, attempt: attempt + 1)
                }
            }
        }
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
        if probeLiveSeconds > 0 {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in
                self?.startLiveCollector()
            }
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        showError("界面加载失败：\(error.localizedDescription)")
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        showError("界面加载失败：\(error.localizedDescription)")
    }

    // MARK: 探针（可证口径的取证手段）

    /// 探针文件里累计的字段（初始探针 + 实时采集共用）
    var probePayload: [String: Any] = [:]

    /// 写探针 JSON（覆盖写）
    func writeProbeFile() {
        guard let path = probeFile else { return }
        if let data = try? JSONSerialization.data(withJSONObject: probePayload, options: [.prettyPrinted, .sortedKeys]) {
            try? data.write(to: URL(fileURLWithPath: path), options: .atomic)
        }
    }

    /// webView 在屏幕上的 Quartz 坐标（左上角原点、y 向下）。
    /// 页面内 getBoundingClientRect 得到的是 CSS 像素坐标（左上角原点），
    /// 两者相加即可得到屏幕点击点，用于自动化拖放取证。
    func webViewQuartzFrame() -> [String: Double] {
        guard let w = webView.window else { return [:] }
        let b = webView.bounds
        // NSView 可能翻转：取两个对角点后用 min/max 归一，避免依赖 isFlipped
        let p0 = webView.convert(CGPoint(x: 0, y: 0), to: nil)
        let p1 = webView.convert(CGPoint(x: b.width, y: b.height), to: nil)
        let s0 = w.convertPoint(toScreen: p0)
        let s1 = w.convertPoint(toScreen: p1)
        let minX = min(s0.x, s1.x)
        let maxX = max(s0.x, s1.x)
        let minC = min(s0.y, s1.y)
        let maxC = max(s0.y, s1.y)
        let sh = (w.screen ?? NSScreen.screens.first)?.frame.height ?? 0
        return [
            "x": minX,
            "y": sh - maxC,   // Quartz 左上角原点：top = 屏幕高 - Cocoa 上边
            "w": maxX - minX,
            "h": maxC - minC,
        ]
    }

    /// 诊断用：屏幕与窗口的 Quartz 矩形
    func screenInfo() -> [String: Any] {
        guard let w = webView.window else { return [:] }
        let scr = w.screen ?? NSScreen.screens.first
        let sh = scr?.frame.height ?? 0
        let wf = w.frame
        let vf = scr?.visibleFrame ?? .zero
        return [
            "screenFrame": ["x": scr?.frame.origin.x ?? 0, "y": 0,
                            "w": scr?.frame.width ?? 0, "h": sh],
            "visibleFrame": ["x": vf.origin.x,
                             "y": sh - vf.maxY,
                             "w": vf.width, "h": vf.height],
            "windowQuartzFrame": ["x": wf.origin.x,
                                  "y": sh - (wf.origin.y + wf.height),
                                  "w": wf.width, "h": wf.height],
        ]
    }

    /// 实时采集：周期性把页面内的拖放事件与导出把手位置写进探针文件。
    /// 只在设置了 OC_STUDIO_PROBE_LIVE_SECONDS 时启用，不影响正常启动。
    func startLiveCollector() {
        // 注入拖放事件记录器（document 级捕获监听，只记录不改变行为）
        let recorderJS = """
        (function () {
          if (window.__probeDragInstalled) return 'already';
          window.__probeDragInstalled = true;
          window.__probeDragEvents = [];
          function rec(e) {
            var t = e.target;
            var desc = '?';
            try {
              if (t && t.closest) {
                if (t.closest('.studio-export-handle')) desc = 'handle';
                else if (t.closest('.dam-tile')) desc = 'tile';
                else if (t.closest('.dam-tile-media')) desc = 'tile-media';
                else desc = (t.tagName || '?');
              }
            } catch (err) { desc = 'err'; }
            var types = '';
            try { types = e.dataTransfer && e.dataTransfer.types ? Array.from(e.dataTransfer.types).join(',') : ''; } catch (err2) {}
            window.__probeDragEvents.push({ type: e.type, target: desc, types: types, t: Date.now() });
            if (window.__probeDragEvents.length > 300) window.__probeDragEvents.shift();
          }
          ['dragstart', 'dragenter', 'dragover', 'drop', 'dragend'].forEach(function (n) {
            document.addEventListener(n, rec, true);
          });
          return 'installed';
        })();
        """
        webView.evaluateJavaScript(recorderJS) { _, _ in }

        let stateJS = """
        (function () {
          var handles = Array.from(document.querySelectorAll('.studio-export-handle')).slice(0, 6).map(function (h) {
            var r = h.getBoundingClientRect();
            var rowEl = h.closest('[data-drow]');
            return { x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2,
                     rowPath: rowEl ? rowEl.getAttribute('data-dpath') : null };
          });
          var toast = document.querySelector('.toast');
          var tiles = Array.from(document.querySelectorAll('.dam-tile')).slice(0, 3).map(function (t) {
            var r = t.getBoundingClientRect();
            var m = t.querySelector('.dam-tile-media');
            var mr = m ? m.getBoundingClientRect() : null;
            return { x: r.x, y: r.y, w: r.width, h: r.height,
                     mx: mr ? mr.x : 0, my: mr ? mr.y : 0, mw: mr ? mr.width : 0, mh: mr ? mr.height : 0 };
          });
          var side = Array.from(document.querySelectorAll('.sidebar-item')).slice(0, 12).map(function (s) {
            var r = s.getBoundingClientRect();
            return { x: r.x, y: r.y, w: r.width, h: r.height,
                     text: (s.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 24) };
          });
          // v1.7 双栏：两栏容器、每一行、路径输入框的实时位置与内容
          var dpPanes = Array.from(document.querySelectorAll('[data-dpane]')).map(function (p) {
            var r = p.getBoundingClientRect();
            return { pane: p.getAttribute('data-dpane'), x: r.x, y: r.y, w: r.width, h: r.height };
          });
          var dpRows = Array.from(document.querySelectorAll('[data-drow]')).map(function (row) {
            var r = row.getBoundingClientRect();
            var paneEl = row.closest('[data-dpane]');
            var nameEl = row.querySelector('.dam-pane-name');
            return {
              pane: paneEl ? paneEl.getAttribute('data-dpane') : null,
              kind: row.getAttribute('data-dkind'),
              path: row.getAttribute('data-dpath'),
              name: nameEl ? (nameEl.textContent || '') : '',
              x: r.x, y: r.y, w: r.width, h: r.height,
              cx: r.x + Math.min(80, r.width / 2), cy: r.y + r.height / 2
            };
          });
          var dpEmpties = Array.from(document.querySelectorAll('.dam-pane-empty')).map(function (e) {
            var r = e.getBoundingClientRect();
            var paneEl = e.closest('[data-dpane]');
            return { pane: paneEl ? paneEl.getAttribute('data-dpane') : null,
                     x: r.x, y: r.y, w: r.width, h: r.height,
                     cx: r.x + Math.min(40, r.width / 2), cy: r.y + r.height / 2 };
          });
          var dpInputs = Array.from(document.querySelectorAll('.dam-pane-head input')).map(function (i) {
            var paneEl = i.closest('[data-dpane]');
            var r = i.getBoundingClientRect();
            return { pane: paneEl ? paneEl.getAttribute('data-dpane') : null,
                     value: i.value || '', x: r.x, y: r.y, w: r.width, h: r.height };
          });
          return JSON.stringify({
            exportHandleCount: document.querySelectorAll('.studio-export-handle').length,
            exportHandleRects: handles,
            tileRects: tiles,
            sidebarItems: side,
            dualPanePanes: dpPanes,
            dualPaneRows: dpRows,
            dualPaneEmpties: dpEmpties,
            dualPaneInputs: dpInputs,
            dragEvents: (window.__probeDragEvents || []).slice(-60),
            dropActive: document.body.classList.contains('studio-drop-active'),
            toast: toast ? toast.textContent : null,
            tileCount: document.querySelectorAll('.dam-tile').length,
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            devicePixelRatio: window.devicePixelRatio
          });
        })();
        """
        var tick = 0
        let total = Int(probeLiveSeconds)
        func poll() {
            self.webView.evaluateJavaScript(stateJS) { result, _ in
                if let s = result as? String, let d = s.data(using: .utf8),
                   let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any] {
                    for (k, v) in obj { self.probePayload[k] = v }
                    self.probePayload["webViewQuartzFrame"] = self.webViewQuartzFrame()
                    self.probePayload["screenInfo"] = self.screenInfo()
                    self.probePayload["liveTick"] = tick
                    self.writeProbeFile()
                }
                tick += 1
                if tick < total {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) { poll() }
                } else {
                    self.probePayload["liveDone"] = true
                    self.writeProbeFile()
                    // 实时采集结束时的最终截图（用于取证：拖放后的界面状态）
                    if let snapPath = envValue("OC_STUDIO_PROBE_SNAPSHOT_FINAL") {
                        let cfg = WKSnapshotConfiguration()
                        cfg.rect = self.webView.bounds
                        self.webView.takeSnapshot(with: cfg) { image, _ in
                            if let image = image, let tiff = image.tiffRepresentation,
                               let rep = NSBitmapImageRep(data: tiff),
                               let png = rep.representation(using: .png, properties: [:]) {
                                try? png.write(to: URL(fileURLWithPath: snapPath), options: .atomic)
                            }
                            self.probePayload["finalSnapshot"] = snapPath
                            self.writeProbeFile()
                        }
                    }
                }
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) { poll() }
    }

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
        for (k, v) in payload { probePayload[k] = v }
        probePayload["webViewQuartzFrame"] = webViewQuartzFrame()
        probePayload["screenInfo"] = screenInfo()
        writeProbeFile()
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

    // MARK: - 原生对话框（WKUIDelegate）
    //
    // v1.9 修复：原先没有实现 WKUIDelegate，WKWebView 会静默丢弃页面里的
    // alert / confirm / prompt（confirm 返回 false、prompt 返回 null），
    // 导致「移入待删除区」这类按钮点了毫无反应。这里把三个对话框接管成 NSAlert。

    /// 把多行提示拆成 (标题, 正文)：NSAlert 的 messageText 只适合放一行短标题。
    private func splitDialogText(_ text: String) -> (head: String, body: String) {
        let lines = text.components(separatedBy: .newlines)
            .map { $0.trimmingCharacters(in: .whitespaces) }
        let first = lines.first ?? text
        let rest = lines.dropFirst().filter { !$0.isEmpty }.joined(separator: "\n")
        // 首行太长时，改用短标题，把全文放进正文，避免标题被截断看不清。
        if first.count > 40 {
            return ("确认操作", text)
        }
        return (first, rest)
    }

    func webView(_ webView: WKWebView,
                 runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping () -> Void) {
        DispatchQueue.main.async {
            let (head, body) = self.splitDialogText(message)
            let alert = NSAlert()
            alert.messageText = head
            alert.informativeText = body
            alert.addButton(withTitle: "好")
            alert.runModal()
            completionHandler()
        }
    }

    func webView(_ webView: WKWebView,
                 runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (Bool) -> Void) {
        DispatchQueue.main.async {
            let (head, body) = self.splitDialogText(message)
            let alert = NSAlert()
            alert.messageText = head
            alert.informativeText = body.isEmpty ? "确认继续吗？" : body
            alert.addButton(withTitle: "确定")
            alert.addButton(withTitle: "取消")
            let response = alert.runModal()
            completionHandler(response == .alertFirstButtonReturn)
        }
    }

    func webView(_ webView: WKWebView,
                 runJavaScriptTextInputPanelWithPrompt prompt: String,
                 defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (String?) -> Void) {
        DispatchQueue.main.async {
            let (head, body) = self.splitDialogText(prompt)
            let alert = NSAlert()
            alert.messageText = head
            alert.informativeText = body
            let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 420, height: 24))
            field.stringValue = defaultText ?? ""
            alert.accessoryView = field
            alert.addButton(withTitle: "确定")
            alert.addButton(withTitle: "取消")
            // 让回车落在输入框上（提交输入），而不是直接触发默认按钮。
            alert.window.initialFirstResponder = field
            let response = alert.runModal()
            if response == .alertFirstButtonReturn {
                let typed = field.stringValue
                completionHandler(typed.isEmpty ? nil : typed)
            } else {
                completionHandler(nil)
            }
        }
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
