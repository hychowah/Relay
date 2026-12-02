import FlutterMacOS
import WebKit

/// Desktop only (macOS). Blocks ads in Browser tabs with WebKit's own content
/// blocker, from the lists `browser_ad_block.dart` gets from the Relay
/// service (WKContentRuleList JSON, which can block loads and hide elements
/// but never run code). One per window.
///
/// On `app.relay/browser`:
/// - `adBlockVersion` loads the lists compiled before and answers their
///   version, or nil.
/// - `adBlockRules` takes the service's `{version, lists}` JSON, compiles
///   it and puts the new lists on every tab that blocks; it answers nil, or
///   why it failed, in which case the lists before stay.
/// - `adBlock {view, on}` puts the lists on the tab or takes them off, from
///   its next load on, and counts what they block there.
/// On `app.relay/ad-block` it reports each load it blocks (`blocked
/// {view, url}`: the tab's view and the load's address).
final class BrowserAdBlock {
  private static let prefix = "relay-ads-"

  private let channel: FlutterMethodChannel
  private let store = WKContentRuleListStore.default()!
  private var lists: [WKContentRuleList] = []
  // The tabs that block now.
  private let blocking = NSHashTable<WKWebView>.weakObjects()

  init(channel: FlutterMethodChannel) {
    self.channel = channel
  }

  func perform(_ call: FlutterMethodCall, view: (Int64) -> WKWebView?, result: @escaping FlutterResult) {
    switch call.method {
    case "adBlockVersion":
      load(result)
    case "adBlockRules":
      compile(call.arguments as? String ?? "", result)
    case "adBlock":
      guard let arguments = call.arguments as? [String: Any],
            let identifier = arguments["view"] as? NSNumber,
            let webView = view(identifier.int64Value) else {
        result(nil)
        return
      }
      BlockCounter.install(on: webView, view: identifier.int64Value, channel: channel)
      set(webView, on: arguments["on"] as? Bool ?? true)
      result(nil)
    default:
      result(FlutterMethodNotImplemented)
    }
  }

  private func set(_ webView: WKWebView, on: Bool) {
    let controller = webView.configuration.userContentController
    lists.forEach(controller.remove)
    if on {
      lists.forEach(controller.add)
      blocking.add(webView)
    } else {
      blocking.remove(webView)
    }
  }

  private func load(_ result: @escaping FlutterResult) {
    store.getAvailableContentRuleListIdentifiers { [weak self] identifiers in
      guard let self = self else { return }
      let ours = (identifiers ?? []).filter { $0.hasPrefix(Self.prefix) }.sorted()
      guard let first = ours.first, let version = Self.version(of: first),
            ours.allSatisfy({ Self.version(of: $0) == version }) else {
        result(nil)
        return
      }
      var found: [WKContentRuleList] = []
      let group = DispatchGroup()
      for identifier in ours {
        group.enter()
        self.store.lookUpContentRuleList(forIdentifier: identifier) { list, _ in
          if let list = list { found.append(list) }
          group.leave()
        }
      }
      group.notify(queue: .main) {
        guard found.count == ours.count else {
          result(nil)
          return
        }
        self.swap(to: found.sorted { $0.identifier < $1.identifier })
        result(version)
      }
    }
  }

  private func compile(_ json: String, _ result: @escaping FlutterResult) {
    guard let data = json.data(using: .utf8),
          let rules = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let version = rules["version"] as? String, version.allSatisfy({ $0.isHexDigit }),
          let sources = rules["lists"] as? [String] else {
      result("The rules are not WebKit lists.")
      return
    }
    var compiled: [WKContentRuleList?] = Array(repeating: nil, count: sources.count)
    var failure: String?
    let group = DispatchGroup()
    for (index, source) in sources.enumerated() {
      group.enter()
      store.compileContentRuleList(
        forIdentifier: "\(Self.prefix)\(version)-\(index)", encodedContentRuleList: source
      ) { list, error in
        compiled[index] = list
        if let error = error { failure = error.localizedDescription }
        group.leave()
      }
    }
    group.notify(queue: .main) { [weak self] in
      guard let self = self else { return }
      let lists = compiled.compactMap { $0 }
      guard failure == nil, lists.count == sources.count else {
        lists.forEach { self.store.removeContentRuleList(forIdentifier: $0.identifier) { _ in } }
        result(failure ?? "WebKit did not compile the lists.")
        return
      }
      self.swap(to: lists)
      // Lists of another version, from before or from a run that stopped.
      self.store.getAvailableContentRuleListIdentifiers { identifiers in
        for identifier in identifiers ?? []
        where identifier.hasPrefix(Self.prefix) && Self.version(of: identifier) != version {
          self.store.removeContentRuleList(forIdentifier: identifier) { _ in }
        }
      }
      result(nil)
    }
  }

  private func swap(to next: [WKContentRuleList]) {
    for webView in blocking.allObjects {
      let controller = webView.configuration.userContentController
      lists.forEach(controller.remove)
      next.forEach(controller.add)
    }
    lists = next
  }

  private static func version(of identifier: String) -> String? {
    identifier.dropFirst(prefix.count).split(separator: "-").first.map(String.init)
  }
}

/// Becomes a Browser tab's navigation delegate only to hear WebKit's private
/// report of each load a content rule list blocked, which Safari counts the
/// same way, and forwards every other call to the delegate before it, as
/// `DownloadPolicy` does. Install it after the downloads' delegate.
private final class BlockCounter: NSObject, WKNavigationDelegate {
  private static var key: UInt8 = 0
  private static let blockedLoad = NSSelectorFromString("blockedLoad")

  private let inner: WKNavigationDelegate?
  private let view: Int64
  private weak var channel: FlutterMethodChannel?

  private init(forwardingTo inner: WKNavigationDelegate?, view: Int64, channel: FlutterMethodChannel) {
    self.inner = inner
    self.view = view
    self.channel = channel
  }

  static func install(on webView: WKWebView, view: Int64, channel: FlutterMethodChannel) {
    if webView.navigationDelegate is BlockCounter { return }
    let counter = BlockCounter(forwardingTo: webView.navigationDelegate, view: view, channel: channel)
    // WKWebView holds its navigation delegate weakly; the web view keeps this one.
    objc_setAssociatedObject(webView, &key, counter, .OBJC_ASSOCIATION_RETAIN)
    webView.navigationDelegate = counter
  }

  override func responds(to aSelector: Selector!) -> Bool {
    super.responds(to: aSelector) || inner?.responds(to: aSelector) == true
  }

  override func forwardingTarget(for aSelector: Selector!) -> Any? {
    if let inner = inner, inner.responds(to: aSelector) { return inner }
    return super.forwardingTarget(for: aSelector)
  }

  // WKNavigationDelegatePrivate; the action is a _WKContentRuleListAction.
  @objc(_webView:contentRuleListWithIdentifier:performedAction:forURL:)
  func ruleList(_ webView: WKWebView, identifier: String, performedAction action: NSObject, for url: URL) {
    guard action.responds(to: Self.blockedLoad),
          (action.value(forKey: "blockedLoad") as? Bool) == true else { return }
    channel?.invokeMethod("blocked", arguments: ["view": NSNumber(value: view), "url": url.absoluteString])
  }
}
