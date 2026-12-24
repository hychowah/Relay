import Cocoa
import FlutterMacOS
import WebKit

/// Desktop only. Decides where a page that a Browser tab's page opens goes. A
/// sized new window (`window.open` with a width or height, as sign-in pages
/// ask) becomes a popup window, a real child of the page. Anything else
/// becomes a new Relay tab: a `target=_blank` link, an unsized `window.open`,
/// a Cmd-click or middle-click on a link, or the link menu's "Open Link in New
/// Tab" (in place of WebKit's "Open Link in New Window"). A form posted to a
/// new window loads in the opener's tab instead, keeping its data. For a new
/// tab it sends `openInNewTab` {view, url, show}, and Relay's tab checks the
/// address.
/// The page gets no window object back: `window.open` returns null, as Relay,
/// not WebKit, makes the new tab's web view.
///
/// It becomes the web view's UI delegate, wraps its navigation delegate, and
/// forwards every call it does not answer (page dialogs, permission requests)
/// to the plugin's own delegates, which it keeps alive. Install it after the
/// other navigation delegates.
final class BrowserNewPages: NSObject, WKUIDelegate {
  static let windowIdentifier = NSUserInterfaceItemIdentifier("RelayBrowserPopup")
  private static var key: UInt8 = 0
  private static let openLinkInNewWindow = "WKMenuItemIdentifierOpenLinkInNewWindow"

  /// Address switching, one setting for the whole app (`linksOpenTabs` on
  /// the browser channel): while on, a person's click on a link that would
  /// load another document in a Browser tab's main frame goes to Relay as a
  /// shown new tab, which brings back the tab already showing that address,
  /// and the tab keeps its page. A link to the page's own address but for its
  /// #fragment, a download link, a form, a redirect, the page's own script,
  /// back/forward, reload and Relay's own loads stay in the tab. Off, links
  /// follow their usual target.
  static var linksOpenTabs = false

  private let channel: FlutterMethodChannel
  /// The tab's web view id; a popup's new tabs open beside its tab.
  private let view: Int64
  private let inner: WKUIDelegate?
  private var popups: [Popup] = []
  /// Set for a popup's own web view: its page called `window.close()`.
  fileprivate var onClose: (() -> Void)?

  fileprivate init(channel: FlutterMethodChannel, view: Int64, forwardingTo inner: WKUIDelegate?) {
    self.channel = channel
    self.view = view
    self.inner = inner
  }

  deinit {
    for popup in popups { popup.window.close() }
  }

  /// Makes a tab's web view open new windows as popups or new tabs; returns
  /// how many popups are open.
  static func install(on webView: WKWebView, view: Int64, channel: FlutterMethodChannel) -> Int {
    if let existing = objc_getAssociatedObject(webView, &key) as? BrowserNewPages {
      return existing.popups.count
    }
    let pages = BrowserNewPages(channel: channel, view: view, forwardingTo: webView.uiDelegate)
    // WKWebView holds its delegates weakly; the web view keeps this one.
    objc_setAssociatedObject(webView, &key, pages, .OBJC_ASSOCIATION_RETAIN)
    // WebKit reads which delegate methods exist when the delegate is set.
    webView.uiDelegate = pages
    LinkClicks.install(on: webView, pages: pages)
    return 0
  }

  /// Closes a tab's popups, with theirs; returns how many were open.
  static func close(on webView: WKWebView) -> Int {
    (objc_getAssociatedObject(webView, &key) as? BrowserNewPages)?.closeAll() ?? 0
  }

  @discardableResult
  fileprivate func closeAll() -> Int {
    let open = popups
    for popup in open { popup.window.close() }
    return open.count
  }

  /// Whether [action] asks for a tab behind the shown one: a Cmd-click or a
  /// middle-click. WebKit gives the button as NSEvent.pressedMouseButtons
  /// does, so the middle one is 4.
  fileprivate static func behind(_ action: WKNavigationAction) -> Bool {
    action.modifierFlags.contains(.command) || action.buttonNumber == 4
  }

  /// Opens [url] in a new Relay tab. A new tab from [action] shows unless it
  /// asks to open behind without Shift held, as in Chrome; one from the link
  /// menu (no action) opens behind. [link] marks a plain click under
  /// [linksOpenTabs]: the person's own load, not a page's popup.
  fileprivate func openInNewTab(_ url: URL?, from action: WKNavigationAction?, link: Bool = false) {
    guard let url = url else { return }
    let show = action.map { !Self.behind($0) || $0.modifierFlags.contains(.shift) } ?? false
    channel.invokeMethod(
      "openInNewTab",
      arguments: ["view": NSNumber(value: view), "url": url.absoluteString, "show": show, "link": link])
  }

  override func responds(to aSelector: Selector!) -> Bool {
    super.responds(to: aSelector) || inner?.responds(to: aSelector) == true
  }

  override func forwardingTarget(for aSelector: Selector!) -> Any? {
    if let inner = inner, inner.responds(to: aSelector) { return inner }
    return super.forwardingTarget(for: aSelector)
  }

  func webView(
    _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
    for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    guard windowFeatures.width != nil || windowFeatures.height != nil else {
      // A new tab gets only an address, so a posted form loads here as before.
      let request = navigationAction.request
      if request.httpMethod ?? "GET" != "GET" || request.httpBody != nil || request.httpBodyStream != nil {
        webView.load(request)
      } else {
        openInNewTab(request.url, from: navigationAction)
      }
      return nil
    }
    let popup = Popup(
      configuration: configuration, opener: webView, features: windowFeatures, view: view, channel: channel)
    popup.onClosed = { [weak self, weak popup] in self?.popups.removeAll { $0 === popup } }
    popups.append(popup)
    return popup.webView
  }

  func webViewDidClose(_ webView: WKWebView) {
    onClose?()
  }

  // WKUIDelegatePrivate; the element is a _WKContextMenuElementInfo. A link's
  // "Open Link in New Window" becomes "Open Link in New Tab", which opens the
  // link behind the shown tab. Without the link's address the item stays
  // WebKit's own, which opens a shown tab through createWebViewWith.
  @objc(_webView:getContextMenuFromProposedMenu:forElement:userInfo:completionHandler:)
  func contextMenu(
    _ webView: WKWebView, proposedMenu menu: NSMenu, forElement element: NSObject, userInfo: NSObject?,
    completionHandler: @escaping (NSMenu) -> Void
  ) {
    if let item = menu.items.first(where: { $0.identifier?.rawValue == Self.openLinkInNewWindow }),
       let url = Self.value(element, "hitTestResult").flatMap({ Self.value($0, "absoluteLinkURL") }) as? URL {
      item.title = "Open Link in New Tab"
      item.target = self
      item.action = #selector(openLinkInNewTab(_:))
      item.representedObject = url
    }
    completionHandler(menu)
  }

  @objc private func openLinkInNewTab(_ item: NSMenuItem) {
    openInNewTab(item.representedObject as? URL, from: nil)
  }

  /// A private property of a WebKit object, or nil where this WebKit has none.
  private static func value(_ object: Any, _ key: String) -> NSObject? {
    guard let object = object as? NSObject, object.responds(to: NSSelectorFromString(key)) else { return nil }
    return object.value(forKey: key) as? NSObject
  }

  /// Whether a person's own input started [action]. A page's script can fake
  /// a Cmd-click, but not this.
  fileprivate static func userInitiated(_ action: WKNavigationAction) -> Bool {
    (value(action, "_isUserInitiated") as? NSNumber)?.boolValue == true
  }

  /// Whether link click [action] in [webView] opens a new tab under
  /// [linksOpenTabs]: it loads another document in the main frame, and is
  /// not a server redirect, which WebKit asks about again as the same click.
  fileprivate static func leavesPage(_ action: WKNavigationAction, in webView: WKWebView) -> Bool {
    func document(_ url: URL?) -> URL? {
      guard let url = url, var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return url }
      parts.fragment = nil
      return parts.url
    }
    return linksOpenTabs && action.targetFrame?.isMainFrame == true && !action.shouldPerformDownload
      && (value(action, "_isRedirect") as? NSNumber)?.boolValue != true
      && document(action.request.url) != document(webView.url)
  }
}

/// Becomes a Browser tab's navigation delegate only to send a person's link
/// click to a new tab, a Cmd-click or middle-click, and any click that leaves
/// the page under `BrowserNewPages.linksOpenTabs`, and forwards every other
/// call to the delegate before it, as `DownloadPolicy` does. The tab's
/// back-forward list hears the loads that stay and the pages they show
/// (`BrowserBackForward`).
private final class LinkClicks: NSObject, WKNavigationDelegate {
  private static var key: UInt8 = 0

  private let inner: WKNavigationDelegate?
  private weak var pages: BrowserNewPages?

  private init(forwardingTo inner: WKNavigationDelegate?, pages: BrowserNewPages) {
    self.inner = inner
    self.pages = pages
  }

  static func install(on webView: WKWebView, pages: BrowserNewPages) {
    let clicks = LinkClicks(forwardingTo: webView.navigationDelegate, pages: pages)
    objc_setAssociatedObject(webView, &key, clicks, .OBJC_ASSOCIATION_RETAIN)
    webView.navigationDelegate = clicks
  }

  override func responds(to aSelector: Selector!) -> Bool {
    super.responds(to: aSelector) || inner?.responds(to: aSelector) == true
  }

  override func forwardingTarget(for aSelector: Selector!) -> Any? {
    if let inner = inner, inner.responds(to: aSelector) { return inner }
    return super.forwardingTarget(for: aSelector)
  }

  func webView(
    _ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
  ) {
    let behind = BrowserNewPages.behind(navigationAction)
    if navigationAction.navigationType == .linkActivated, BrowserNewPages.userInitiated(navigationAction),
       behind || BrowserNewPages.leavesPage(navigationAction, in: webView),
       let pages = pages {
      pages.openInNewTab(navigationAction.request.url, from: navigationAction, link: !behind)
      decisionHandler(.cancel)
      return
    }
    BrowserBackForward.loading(navigationAction, in: webView)
    let asked: Void? = inner?.webView?(webView, decidePolicyFor: navigationAction, decisionHandler: {
      decisionHandler($0)
    })
    if asked == nil { decisionHandler(.allow) }
  }

  func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
    BrowserBackForward.shown(in: webView)
    inner?.webView?(webView, didCommit: navigation)
  }
}

/// One popup window. Its web view is made from the configuration WebKit passed,
/// so `window.opener`, `postMessage`, cookies and the opener's handle all work.
private final class Popup: NSObject, WKNavigationDelegate, NSWindowDelegate {
  let webView: WKWebView
  let window: NSWindow
  var onClosed: (() -> Void)?
  private let children: BrowserNewPages
  private let channel: FlutterMethodChannel
  private var committed = false
  private var address: NSKeyValueObservation?

  init(
    configuration: WKWebViewConfiguration, opener: WKWebView, features: WKWindowFeatures,
    view: Int64, channel: FlutterMethodChannel
  ) {
    self.channel = channel
    webView = WKWebView(frame: .zero, configuration: configuration)
    // The user agent belongs to the web view, not its configuration.
    webView.customUserAgent = opener.customUserAgent
    let screen = (opener.window?.screen ?? NSScreen.main)?.visibleFrame.size
      ?? NSSize(width: 1200, height: 900)
    func side(_ asked: NSNumber?, _ fallback: CGFloat, _ limit: CGFloat) -> CGFloat {
      min(max(asked.map { CGFloat($0.doubleValue) } ?? fallback, 240), limit)
    }
    let size = NSSize(
      width: side(features.width, 900, screen.width), height: side(features.height, 700, screen.height - 40))
    window = NSWindow(
      contentRect: NSRect(origin: .zero, size: size),
      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    children = BrowserNewPages(channel: channel, view: view, forwardingTo: nil)
    super.init()

    window.isReleasedWhenClosed = false
    window.identifier = BrowserNewPages.windowIdentifier
    window.tabbingMode = .disallowed
    window.minSize = NSSize(width: 240, height: 160)
    window.contentView = webView
    window.delegate = self
    webView.navigationDelegate = self
    webView.uiDelegate = children
    children.onClose = { [weak self] in self?.window.close() }
    // The title bar names the site, since the popup has no address bar.
    address = webView.observe(\.url, options: [.initial, .new]) { [weak self] view, _ in
      self?.window.title = view.url?.host ?? view.url?.absoluteString ?? ""
    }
    if let parent = opener.window?.frame {
      window.setFrameOrigin(NSPoint(x: parent.midX - size.width / 2, y: parent.midY - size.height / 2))
    } else {
      window.center()
    }
    window.makeKeyAndOrderFront(nil)
  }

  deinit {
    window.delegate = nil
  }

  func windowWillClose(_ notification: Notification) {
    children.closeAll()
    address = nil
    webView.stopLoading()
    // Let AppKit finish closing before the window and its web view are released.
    DispatchQueue.main.async { self.onClosed?() }
  }

  func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
    committed = true
  }

  // The Browser's address rule (Dart `pageAllowed`) decides every
  // main-frame load. A popup refused before it shows any page closes.
  private func decide(_ action: WKNavigationAction, _ done: @escaping (Bool) -> Void) {
    guard action.targetFrame?.isMainFrame == true, let url = action.request.url?.absoluteString else {
      done(true)
      return
    }
    // A popup shares its tab's profile, which names the tab's route.
    var arguments = ["url": url]
    arguments["profile"] = webView.configuration.websiteDataStore.identifier?.uuidString
    channel.invokeMethod("allowPopupPage", arguments: arguments) { [weak self] result in
      let allowed = result as? Bool == true
      done(allowed)
      if !allowed, self?.committed == false { self?.window.close() }
    }
  }

  #if compiler(>=6.0)
    func webView(
      _ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
      decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
    ) {
      decide(navigationAction) { allowed in
        DispatchQueue.main.async { decisionHandler(allowed ? .allow : .cancel) }
      }
    }
  #else
    func webView(
      _ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
      decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
      decide(navigationAction) { allowed in
        DispatchQueue.main.async { decisionHandler(allowed ? .allow : .cancel) }
      }
    }
  #endif
}
