import FlutterMacOS
import WebKit

/// Desktop only (macOS). A Browser tab's back-forward list as bytes for its
/// file, and a new web view given it back; flutter/lib/pages/back_forward_list.dart
/// asks. The bytes are WebKit's own state, which it ignores when it cannot
/// read them.
///
/// The state also holds what a form sent, a password too, and a web view given
/// it back sends the form again. So `read` gives nothing of a web view once a
/// form's result has shown in it, or once a frame has sent a form, whose
/// result is not told apart.
enum BrowserBackForward {
  private final class Forms {
    var sending = false
    var showedResult = false
  }
  private static let forms = NSMapTable<WKWebView, Forms>.weakToStrongObjects()

  /// Hears each load a Browser page is about to make, redirects included, so
  /// a form that a redirect answers does not count.
  static func loading(_ action: WKNavigationAction, in webView: WKWebView) {
    guard let frame = action.targetFrame else { return }
    let known = forms.object(forKey: webView) ?? Forms()
    let post = action.request.httpMethod == "POST"
    if frame.isMainFrame { known.sending = post } else if post { known.showedResult = true }
    forms.setObject(known, forKey: webView)
  }

  /// Hears that the page of the last load has started to show.
  static func shown(in webView: WKWebView) {
    if let known = forms.object(forKey: webView), known.sending { known.showedResult = true }
  }

  static func read(_ webView: WKWebView) -> FlutterStandardTypedData? {
    if forms.object(forKey: webView)?.showedResult == true { return nil }
    return (webView.interactionState as? Data).map { FlutterStandardTypedData(bytes: $0) }
  }

  /// Gives [webView], which has loaded nothing yet, the [list] and starts
  /// loading its current page, from the cache when it can. False when WebKit
  /// did not take the list.
  static func reopen(_ webView: WKWebView, _ list: Data) -> Bool {
    webView.interactionState = list
    return webView.backForwardList.currentItem != nil
  }
}
