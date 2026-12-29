import Cocoa
import FlutterMacOS
import Network
import WebKit
import webview_flutter_wkwebview

class MainFlutterWindow: NSWindow {
  /// The Browser tab whose fullscreen page fills the screen, and whether
  /// Relay put the window into macOS fullscreen for it.
  private var screenPage: Int64?
  private var ownsFullScreen = false
  // Flutter's engine gives each key a page leaves unused, such as a letter,
  // to Relay's focused text field, but never one the page uses, such as a
  // space. So while a field has the keyboard, a page's script focusing an
  // element must not take it, as browsers keep it in their address bar; only
  // the user's press on the page does (bug report of 2026-12-01). A field
  // that lets go after that press hands the keyboard to Flutter's view, which
  // would take it from the page again; only a press on Relay moves it there.
  // Both are named by class, as Flutter does not publish them.
  // Relay itself also hands a page the keyboard, as when the tab search picks
  // its tab (takeKeyboard).
  private var givingPageKeyboard = false
  override func makeFirstResponder(_ responder: NSResponder?) -> Bool {
    if Self.inPage(responder), Self.named(firstResponder, "FlutterTextInputPlugin"),
       pressOnPage != true, !givingPageKeyboard {
      return false
    }
    if Self.named(responder, "FlutterView"), Self.inPage(firstResponder), pressOnPage != false {
      return false
    }
    // The page giving up the keyboard keeps its selection, so a question
    // typed in Relay's field about it is sent with it (bug report of
    // 2026-12-08).
    Self.page(of: firstResponder)?.keepSelectionWithoutKeyboard()
    return super.makeFirstResponder(responder)
  }

  // A key that neither the page with the keyboard nor Flutter used ends up
  // here. AppKit's window would offer it to its views again as a shortcut,
  // and the page would take it as a new press, over and over: thousands of
  // key presses a second for one letter typed outside a text box. Only plain
  // Escape goes on: WebKit does not take it again, and AppKit has uses for it,
  // such as leaving full screen.
  override func keyDown(with event: NSEvent) {
    let plainEscape = event.charactersIgnoringModifiers == "\u{1b}"
      && event.modifierFlags.intersection(.deviceIndependentFlagsMask).isEmpty
    if plainEscape || !Self.inPage(firstResponder) { super.keyDown(with: event) }
  }

  // Relay's own keys (relay_keys.dart) work even while a page has the
  // keyboard. AppKit would route them to the page first, whose script could
  // keep them. So they go to Flutter before AppKit routes them, as Flutter's
  // own text field sends key combinations. A page filling the screen keeps
  // them. Flutter sends the list at startup (relayKeys): each key by the
  // character it types or by its key code, and whether Shift is held with Cmd.
  private var relayKeys: [(character: String?, keyCode: Int?, shift: Bool)] = []

  private func sendShortcutKeysToFlutter() {
    var captured = Set<UInt16>()
    _ = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .keyUp, .flagsChanged]) { [weak self] event in
      guard let window = self, event.window === window,
            let flutter = window.contentViewController as? FlutterViewController else { return event }
      if event.type == .flagsChanged {
        if !captured.isEmpty, Self.inPage(window.firstResponder) { flutter.flagsChanged(with: event) }
        return event
      }
      if event.type == .keyUp {
        guard captured.remove(event.keyCode) != nil else { return event }
        // Flutter already monitors Cmd releases in its own view and text fields.
        if Self.named(window.firstResponder, "FlutterView") ||
           Self.named(window.firstResponder, "FlutterTextInputPlugin") {
          return event
        }
        flutter.keyUp(with: event)
        return nil
      }
      // A fresh down supersedes a release lost when the window lost focus.
      if !event.isARepeat { captured.remove(event.keyCode) }
      let held = event.modifierFlags.intersection([.command, .control, .option, .shift])
      let character = event.charactersIgnoringModifiers?.lowercased()
      guard held == .command || held == [.command, .shift],
            window.relayKeys.contains(where: { key in
              key.shift == held.contains(.shift)
                && (key.keyCode.map { $0 == Int(event.keyCode) } ?? (key.character == character))
            }),
            window.screenPage == nil else { return event }
      captured.insert(event.keyCode)
      flutter.keyDown(with: event)
      return nil
    }
  }

  private static func named(_ responder: NSResponder?, _ name: String) -> Bool {
    responder.map { String(describing: type(of: $0)) == name } ?? false
  }

  private static func inPage(_ responder: NSResponder?) -> Bool { page(of: responder) != nil }

  /// The web view [responder] is in, if any.
  private static func page(of responder: NSResponder?) -> WKWebView? {
    guard let view = responder as? NSView else { return nil }
    return sequence(first: view, next: { $0.superview }).first { $0 is WKWebView } as? WKWebView
  }

  /// The view a mouse event lands on.
  private func hit(_ event: NSEvent) -> NSView? {
    guard let view = contentView, let frame = view.superview else { return nil }
    return view.hitTest(frame.convert(event.locationInWindow, from: nil))
  }

  /// For a press in this window being handled, whether it is on a page;
  /// nil for any other event.
  private var pressOnPage: Bool? {
    guard let event = NSApp.currentEvent, event.window === self,
          [.leftMouseDown, .rightMouseDown, .otherMouseDown].contains(event.type) else { return nil }
    return Self.inPage(hit(event))
  }

  override func awakeFromNib() {
    MainFlutterWindow.keepWebViewsAttached()
    let flutterViewController = FlutterViewController()
    let windowFrame = self.frame
    self.contentViewController = flutterViewController
    self.setFrame(windowFrame, display: true)
    self.setContentSize(NSSize(width: 1280, height: 800))
    self.minSize = NSSize(width: 720, height: 600)
    self.center()
    // AppKit reopens the window at the size and position it was last left.
    self.setFrameAutosaveName("RelayMainWindow")

    RegisterGeneratedPlugins(registry: flutterViewController)
    sendShortcutKeysToFlutter()

    let browser = FlutterMethodChannel(
      name: "app.relay/browser", binaryMessenger: flutterViewController.engine.binaryMessenger
    )
    // Browser tabs' downloads report to browser_downloads.dart from startup.
    let downloads = BrowserDownloads(channel: FlutterMethodChannel(
      name: "app.relay/downloads", binaryMessenger: flutterViewController.engine.binaryMessenger
    ))
    let adBlock = BrowserAdBlock(channel: FlutterMethodChannel(
      name: "app.relay/ad-block", binaryMessenger: flutterViewController.engine.binaryMessenger
    ))
    browser.setMethodCallHandler { [weak self, weak flutterViewController] call, result in
      if call.method == "relayKeys" {
        let keys = call.arguments as? [[String: Any]] ?? []
        self?.relayKeys = keys.map {
          ($0["character"] as? String, $0["keyCode"] as? Int, $0["shift"] as? Bool ?? false)
        }
        result(nil)
        return
      }
      if call.method.hasPrefix("adBlock") {
        adBlock.perform(call, view: { identifier in
          flutterViewController.flatMap {
            FWFWebViewFlutterWKWebViewExternalAPI.webView(forIdentifier: identifier, withPluginRegistry: $0)
          }
        }, result: result)
        return
      }
      if call.method == "documentStartScript" || call.method == "fillScreen" {
        guard let registry = flutterViewController, let window = self,
              let arguments = call.arguments as? [String: Any],
              let identifier = arguments["view"] as? NSNumber else {
          result(FlutterError(code: call.method, message: "The page has no web view.", details: nil))
          return
        }
        if let on = arguments["on"] as? Bool {
          window.fillScreen(identifier.int64Value, on)
        } else if let source = arguments["source"] as? String,
                  let view = FWFWebViewFlutterWKWebViewExternalAPI.webView(
                    forIdentifier: identifier.int64Value, withPluginRegistry: registry
                  ) {
          view.configuration.userContentController.addUserScript(
            WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: false)
          )
        }
        result(nil)
        return
      }
      // A VPN or local tab's profile sends every load through the Relay
      // backend's tunnel (HTTP CONNECT), with no fallback to a direct
      // connection; macOS never sends localhost or 127.0.0.1 to it. The
      // tunnel carries only TCP, so unless `webRtc` is true, WebRTC, whose
      // UDP would show the Mac's address, is turned off with WebKit's private
      // setting, which also covers frames and popups; a VPN tab without it
      // does not load. A `login` goes to the backend each time it answers 407.
      if call.method == "proxyPage" {
        guard let registry = flutterViewController, let arguments = call.arguments as? [String: Any],
              let identifier = arguments["view"] as? NSNumber, let host = arguments["host"] as? String,
              let port = arguments["port"] as? Int,
              let view = FWFWebViewFlutterWKWebViewExternalAPI.webView(
                forIdentifier: identifier.int64Value, withPluginRegistry: registry
              ) else {
          result(FlutterError(code: "proxyPage", message: "The page has no web view.", details: nil))
          return
        }
        if arguments["webRtc"] as? Bool != true {
          let preferences = view.configuration.preferences
          guard preferences.responds(to: Selector(("_setPeerConnectionEnabled:"))) else {
            result(FlutterError(code: "proxyPage", message: "WebRTC cannot be turned off on this macOS.", details: nil))
            return
          }
          preferences.setValue(false, forKey: "peerConnectionEnabled")
        }
        var proxy = ProxyConfiguration(httpCONNECTProxy: .hostPort(
          host: NWEndpoint.Host(host), port: NWEndpoint.Port(integerLiteral: UInt16(port))))
        proxy.allowFailover = false
        if let login = arguments["login"] as? String { proxy.applyCredential(username: login, password: "relay") }
        view.configuration.websiteDataStore.proxyConfigurations = [proxy]
        result(nil)
        return
      }
      if call.method == "backForwardList" || call.method == "reopenBackForwardList" {
        guard let registry = flutterViewController, let arguments = call.arguments as? [String: Any],
              let identifier = arguments["view"] as? NSNumber,
              let view = FWFWebViewFlutterWKWebViewExternalAPI.webView(
                forIdentifier: identifier.int64Value, withPluginRegistry: registry
              ) else {
          result(nil)
          return
        }
        if let list = arguments["list"] as? FlutterStandardTypedData {
          result(BrowserBackForward.reopen(view, list.data))
        } else {
          result(BrowserBackForward.read(view))
        }
        return
      }
      if call.method == "downloads" {
        guard let registry = flutterViewController, let identifier = call.arguments as? NSNumber,
              let view = FWFWebViewFlutterWKWebViewExternalAPI.webView(
                forIdentifier: identifier.int64Value, withPluginRegistry: registry
              ) else {
          result(FlutterError(code: "downloads", message: "The page has no web view.", details: nil))
          return
        }
        downloads.install(on: view)
        result(nil)
        return
      }
      if call.method == "linksOpenTabs" {
        BrowserNewPages.linksOpenTabs = call.arguments as? Bool == true
        result(nil)
        return
      }
      if call.method == "newPages" || call.method == "closePopups" {
        guard let registry = flutterViewController, let identifier = call.arguments as? NSNumber,
              let view = FWFWebViewFlutterWKWebViewExternalAPI.webView(
                forIdentifier: identifier.int64Value, withPluginRegistry: registry
              ) else {
          result(FlutterError(code: "newPages", message: "The page has no web view.", details: nil))
          return
        }
        result(call.method == "newPages"
          ? BrowserNewPages.install(on: view, view: identifier.int64Value, channel: browser)
          : BrowserNewPages.close(on: view))
        return
      }
      #if DEBUG
        // Mac checks send real mouse input this way: queued AppKit events
        // reach Flutter, WebKit and PDFKit as a user's would, unlike a
        // test's own taps. `type` is down, dragged, up or moved, at Flutter's
        // logical `x` and `y` from the window's content top left.
        if call.method == "mouse" {
          guard let window = self, let view = window.contentView,
                let arguments = call.arguments as? [String: Any],
                let type = arguments["type"] as? String,
                let x = arguments["x"] as? Double, let y = arguments["y"] as? Double else {
            result(nil)
            return
          }
          let kinds: [String: NSEvent.EventType] = [
            "down": .leftMouseDown, "dragged": .leftMouseDragged, "up": .leftMouseUp,
            "moved": .mouseMoved,
          ]
          if type == "down" || (type == "moved" && !NSApp.isActive) {
            NSApp.activate(ignoringOtherApps: true)
            window.makeKeyAndOrderFront(nil)
          }
          let point = view.convert(NSPoint(x: x, y: view.isFlipped ? y : view.bounds.height - y), to: nil)
          // A moved event also moves the real pointer there: WebKit finds the
          // item under the mouse from the pointer, not only from events.
          if type == "moved", let screen = NSScreen.screens.first {
            let global = window.convertPoint(toScreen: point)
            CGWarpMouseCursorPosition(CGPoint(x: global.x, y: screen.frame.height - global.y))
          }
          if let kind = kinds[type], let event = NSEvent.mouseEvent(
            with: kind, location: point, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
            windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1,
            pressure: type == "up" ? 0 : 1) {
            NSApp.postEvent(event, atStart: false)
          }
          // Where AppKit sends a click at that point, for the check to report.
          let hit = view.superview.flatMap { view.hitTest($0.convert(point, from: nil)) }
          result([
            "hit": hit.map { String(describing: Swift.type(of: $0)) } ?? "none",
            "key": window.isKeyWindow, "active": NSApp.isActive,
            "responder": window.firstResponder.map { String(describing: Swift.type(of: $0)) } ?? "none",
          ])
          return
        }
        // Mac checks type this way: each character of `text`, which only
        // uses the keys listed, is queued as a key press and release to the
        // window's first responder, as a user's typing is. With `command`
        // and `shift`, each is pressed with those keys held, as Cmd+Shift+F
        // or Cmd+1.
        if call.method == "keys" {
          guard let window = self, let arguments = call.arguments as? [String: Any],
                let text = arguments["text"] as? String else {
            result(nil)
            return
          }
          // A keyboard also sets which side's key is held, here the left
          // one's (0x8, 0x2); Flutter reads only those.
          var held: NSEvent.ModifierFlags = []
          if arguments["command"] as? Bool == true { held.formUnion([.command, .init(rawValue: 0x8)]) }
          if arguments["shift"] as? Bool == true { held.formUnion([.shift, .init(rawValue: 0x2)]) }
          let codes: [Character: UInt16] = [
            "a": 0, "b": 11, "c": 8, "d": 2, "f": 3, "l": 37, " ": 49, "1": 18, "t": 17,
          ]
          for character in text {
            // As AppKit gives them: Shift makes a capital.
            let typed = held.contains(.shift) ? character.uppercased() : String(character)
            let phase = arguments["phase"] as? String
            for kind in [NSEvent.EventType.keyDown, .keyUp] {
              if phase == "down" && kind == .keyUp || phase == "up" && kind == .keyDown { continue }
              if let code = codes[character], let event = NSEvent.keyEvent(
                with: kind, location: .zero, modifierFlags: held,
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                context: nil, characters: typed,
                charactersIgnoringModifiers: typed, isARepeat: false, keyCode: code) {
                NSApp.postEvent(event, atStart: false)
              }
            }
          }
          result(nil)
          return
        }
      #endif
      if call.method == "pdf" {
        guard let registry = flutterViewController, let arguments = call.arguments as? [String: Any],
              let identifier = arguments["view"] as? NSNumber,
              let view = FWFWebViewFlutterWKWebViewExternalAPI.webView(
                forIdentifier: identifier.int64Value, withPluginRegistry: registry
              ) else {
          result(nil)
          return
        }
        BrowserPDF.perform(
          arguments, on: view, identifier: identifier.int64Value, channel: browser,
          downloads: downloads, result: result)
        return
      }
      if call.method == "fetch" {
        guard let registry = flutterViewController, let arguments = call.arguments as? [String: Any],
              let identifier = arguments["view"] as? NSNumber,
              let address = arguments["url"] as? String, let url = URL(string: address),
              let largest = arguments["largest"] as? Int,
              let view = FWFWebViewFlutterWKWebViewExternalAPI.webView(
                forIdentifier: identifier.int64Value, withPluginRegistry: registry
              ) else {
          result(nil)
          return
        }
        let redirects = arguments["redirects"] as? Bool ?? true
        BrowserFetch.fetch(url, largest: largest, redirects: redirects, for: view, result: result)
        return
      }
      // A preview is the picture of a tab's page (tab_pictures.dart,
      // report_pictures.dart), at the width and JPEG quality
      // page_picture.dart gives with the view. A PDF in
      // Relay's viewer gives none, rather than a picture of the whole PDF.
      if call.method == "snapshot" || call.method == "selection" || call.method == "preview" {
        let picture = call.arguments as? [String: Any]
        guard let registry = flutterViewController,
              let identifier = call.arguments as? NSNumber ?? picture?["view"] as? NSNumber,
              let view = FWFWebViewFlutterWKWebViewExternalAPI.webView(
                forIdentifier: identifier.int64Value, withPluginRegistry: registry
              ), !view.bounds.isEmpty else {
          if call.method != "snapshot" { result(nil); return }
          result(FlutterError(code: "capture", message: "Open the page before capturing it.", details: nil))
          return
        }
        // A PDF shown in Relay's own viewer answers for the page under it.
        if let pdf = BrowserPDF.shown(on: view) {
          if call.method == "preview" {
            result(nil)
          } else if call.method == "selection" {
            result(pdf.selection)
          } else if let png = pdf.snapshot() {
            result(FlutterStandardTypedData(bytes: png))
          } else {
            result(FlutterError(code: "capture", message: "Page capture failed.", details: nil))
          }
          return
        }
        if call.method == "selection" {
          // WebKit's Services interface also reads the focused embedded PDF.
          // PDF selections use AppKit's legacy plain-text pasteboard type.
          let board = NSPasteboard.withUniqueName()
          defer { board.releaseGlobally() }
          let textType = NSPasteboard.PasteboardType("NSStringPboardType")
          let requestor: AnyObject = view
          if requestor.writeSelection?(to: board, types: [textType]) == true,
             let text = board.string(forType: textType), !text.isEmpty {
            result(String(text.prefix(4000)))
          } else {
            result(nil)
          }
          return
        }
        let width = picture?["width"] as? Int ?? 0
        let quality = picture?["quality"] as? Int ?? 0
        let config = WKSnapshotConfiguration()
        config.snapshotWidth = NSNumber(value: Double(min(view.bounds.width, picture != nil ? CGFloat(width) : 1600)))
        view.takeSnapshot(with: config) { image, error in
          guard let image,
                let bytes = picture != nil
                  ? previewJPEG(image, width: width, quality: quality)
                  : image.tiffRepresentation.flatMap({
                      NSBitmapImageRep(data: $0)?.representation(using: .png, properties: [:])
                    }) else {
            result(FlutterError(code: "capture", message: error?.localizedDescription ?? "Page capture failed.", details: nil))
            return
          }
          result(FlutterStandardTypedData(bytes: bytes))
        }
        return
      }
      if call.method == "takeKeyboard" {
        if let window = self, let registry = flutterViewController,
           let identifier = call.arguments as? NSNumber,
           let view = FWFWebViewFlutterWKWebViewExternalAPI.webView(
             forIdentifier: identifier.int64Value, withPluginRegistry: registry
           ) {
          window.givingPageKeyboard = true
          _ = window.makeFirstResponder(view)
          window.givingPageKeyboard = false
        }
        result(nil)
        return
      }
      if call.method == "playing" {
        // WebKit's private flag behind Safari's sound icon: audible media or
        // Web Audio in any frame of the page. Nil when WebKit lacks it.
        let key = "_isPlayingAudio"
        guard let registry = flutterViewController, let identifier = call.arguments as? NSNumber,
              let view = FWFWebViewFlutterWKWebViewExternalAPI.webView(
                forIdentifier: identifier.int64Value, withPluginRegistry: registry
              ), view.responds(to: NSSelectorFromString(key)) else {
          result(nil)
          return
        }
        result((view.value(forKey: key) as? NSNumber)?.boolValue)
        return
      }
      if call.method == "memory" {
        // One call reads Relay and every listed tab, so a reading costs one
        // lookup and one system call per tab.
        guard let registry = flutterViewController else {
          result(nil)
          return
        }
        var views: [NSNumber: [NSNumber]] = [:]
        for identifier in call.arguments as? [NSNumber] ?? [] {
          guard let view = FWFWebViewFlutterWKWebViewExternalAPI.webView(
                  forIdentifier: identifier.int64Value, withPluginRegistry: registry
                ) else { continue }
          let process = MainFlutterWindow.webProcess(of: view)
          if process > 0, let bytes = MainFlutterWindow.footprint(of: process) {
            views[identifier] = [NSNumber(value: process), NSNumber(value: bytes)]
          }
        }
        result(["app": NSNumber(value: MainFlutterWindow.footprint(of: getpid()) ?? 0), "views": views])
        return
      }
      guard call.method == "safariVersion" else {
        result(FlutterMethodNotImplemented)
        return
      }
      let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.apple.Safari")
      let safari = url.flatMap { Bundle(url: $0) }
      result(safari?.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String)
    }

    // AppKit gives a press on a page, or on the PDF viewer inside it, to the
    // web view, never to Flutter, so Flutter's menus would stay open. Relay
    // is told where, at Flutter's logical position, to close them there
    // (page_press.dart). A press on Relay's own menu drawn over the page
    // hits Flutter's view instead.
    let pagePress = FlutterMethodChannel(
      name: "app.relay/page-press", binaryMessenger: flutterViewController.engine.binaryMessenger
    )
    NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown]) {
      [weak self] event in
      guard let window = self, event.window === window, let view = window.contentView,
            MainFlutterWindow.inPage(window.hit(event))
      else { return event }
      let point = view.convert(event.locationInWindow, from: nil)
      pagePress.invokeMethod("pressed", arguments: [
        "x": point.x, "y": view.isFlipped ? point.y : view.bounds.height - point.y,
      ])
      return event
    }

    // Leaving macOS fullscreen by hand also ends the page's fullscreen.
    NotificationCenter.default.addObserver(
      forName: NSWindow.didExitFullScreenNotification, object: self, queue: .main
    ) { [weak self] _ in
      guard let window = self else { return }
      window.ownsFullScreen = false
      if window.screenPage != nil {
        window.screenPage = nil
        browser.invokeMethod("leftScreen", arguments: nil)
      }
    }

    super.awakeFromNib()
  }

  /// On every frame Flutter adds each web view's container to its parent
  /// again, under a view of Flutter's own that it then puts back on top. To
  /// reorder them AppKit takes the container out of the window and puts it
  /// back, and WebKit then finds the item under the mouse from the wrong
  /// place: as far below and to the right of the mouse as the page is inside
  /// the window, until the mouse moves (bug reports of 2026-11-24). Flutter's
  /// two container classes skip adding a view to the parent it already has;
  /// the views end in the same order (the move back on top does not go
  /// through `addSubview:`). If a Flutter update renames them or gives them
  /// their own `addSubview:`, nothing is changed; a new parent class with its
  /// own would be bypassed, as this calls NSView's directly. So run
  /// hover_redraw_test.dart after each Flutter upgrade.
  private static func keepWebViewsAttached() {
    let selector = #selector(NSView.addSubview(_:))
    guard let method = class_getInstanceMethod(NSView.self, selector) else { return }
    typealias AddSubview = @convention(c) (NSView, Selector, NSView) -> Void
    let add = unsafeBitCast(method_getImplementation(method), to: AddSubview.self)
    let keep: @convention(block) (NSView, NSView) -> Void = { parent, child in
      if child.superview === parent { return }
      add(parent, selector, child)
    }
    for name in ["FlutterMutatorView", "FlutterPathClipView"] {
      guard let type = NSClassFromString(name) else { continue }
      class_addMethod(type, selector, imp_implementationWithBlock(keep), method_getTypeEncoding(method))
    }
  }

  /// Puts the window into macOS fullscreen for a Browser tab's fullscreen
  /// page, and takes it back out only if Relay put it there.
  private func fillScreen(_ page: Int64, _ on: Bool) {
    let full = styleMask.contains(.fullScreen)
    if on {
      screenPage = page
      if !full {
        ownsFullScreen = true
        toggleFullScreen(nil)
      }
    } else if screenPage == page {
      screenPage = nil
      if ownsFullScreen {
        ownsFullScreen = false
        if full { toggleFullScreen(nil) }
      }
    }
  }

  /// The web view's WebContent process, from WebKit's private
  /// `_webProcessIdentifier`; 0 before the page's process starts.
  private static func webProcess(of view: WKWebView) -> pid_t {
    let key = "_webProcessIdentifier"
    guard view.responds(to: NSSelectorFromString(key)) else { return 0 }
    return (view.value(forKey: key) as? NSNumber)?.int32Value ?? 0
  }

  /// A process's physical footprint in bytes: Activity Monitor's Memory.
  private static func footprint(of process: pid_t) -> UInt64? {
    var usage = rusage_info_v2()
    let status = withUnsafeMutablePointer(to: &usage) {
      $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) {
        proc_pid_rusage(process, RUSAGE_INFO_V2, $0)
      }
    }
    return status == 0 ? usage.ri_phys_footprint : nil
  }

  // Browser popups never outlive the window whose tabs opened them.
  override func close() {
    for window in NSApp.windows where window.identifier == BrowserNewPages.windowIdentifier {
      window.close()
    }
    super.close()
  }
}

/// A preview: [image] as a JPEG [width] pixels wide at any screen scale, or
/// its own pixel width if narrower, at [quality] (1 to 100).
private func previewJPEG(_ image: NSImage, width: Int, quality: Int) -> Data? {
  guard image.size.width > 0 else { return nil }
  let width = min(width, image.representations.map(\.pixelsWide).max() ?? Int(image.size.width))
  guard width > 0 else { return nil }
  let height = max(1, Int((image.size.height * CGFloat(width) / image.size.width).rounded()))
  guard let bitmap = NSBitmapImageRep(
          bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height,
          bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
          colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
        let context = NSGraphicsContext(bitmapImageRep: bitmap) else { return nil }
  let rect = NSRect(x: 0, y: 0, width: width, height: height)
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = context
  NSColor.white.setFill()
  NSBezierPath(rect: rect).fill()
  image.draw(in: rect)
  NSGraphicsContext.restoreGraphicsState()
  return bitmap.representation(using: .jpeg, properties: [.compressionFactor: Double(quality) / 100])
}

extension WKWebView {
  /// The session settings for every fetch Relay makes for a tab, such as its
  /// PDF or site icon: they carry the tab's proxy (see "proxyPage" above), so a
  /// VPN tab's fetches never leave its tunnel. Ephemeral, with no cookies.
  var tabFetches: URLSessionConfiguration {
    let fetches = URLSessionConfiguration.ephemeral
    fetches.proxyConfigurations = configuration.websiteDataStore.proxyConfigurations
    return fetches
  }

  /// Keeps the page's selection, drawn as inactive, once the page gives up
  /// the keyboard, as Safari's pages keep theirs while its address bar has
  /// it. WebKit otherwise clears the selection then. It offers this only as
  /// private C calls; where this WebKit lacks them, nothing changes.
  func keepSelectionWithoutKeyboard() {
    let pageRef = NSSelectorFromString("_pageRefForTransitionToWKWebView")
    guard let keep = Self.maintainInactiveSelection, responds(to: pageRef),
          let page = unsafeBitCast(
            method(for: pageRef), to: (@convention(c) (AnyObject, Selector) -> OpaquePointer?).self
          )(self, pageRef) else { return }
    keep(page, true)
  }

  private static let maintainInactiveSelection = dlsym(
    UnsafeMutableRawPointer(bitPattern: -2), "WKPageSetMaintainsInactiveSelection"
  ).map { unsafeBitCast($0, to: (@convention(c) (OpaquePointer, Bool) -> Void).self) }
}
