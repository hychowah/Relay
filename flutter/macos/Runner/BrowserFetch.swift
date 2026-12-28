import FlutterMacOS
import WebKit

/// Desktop only. A fetch Relay makes for a Browser tab (flutter/lib/pages/tab_fetch.dart),
/// such as its site icon or a copied image, over the tab's own route, so a VPN
/// tab's fetch comes through its tunnel. It sends no cookies, and follows a
/// redirect only when `redirects` says so. The answer is the bytes, or nil for
/// anything but a 2xx answer within 15 s and `largest` bytes.
enum BrowserFetch {
  static func fetch(
    _ url: URL, largest: Int, redirects: Bool, for webView: WKWebView, result: @escaping FlutterResult
  ) {
    let configuration = webView.tabFetches
    configuration.timeoutIntervalForResource = 15
    let fetch = TabFetch(largest: largest, redirects: redirects, result)
    let session = URLSession(configuration: configuration, delegate: fetch, delegateQueue: nil)
    session.dataTask(with: url).resume()
    session.finishTasksAndInvalidate()
  }
}

private final class TabFetch: NSObject, URLSessionDataDelegate {
  private let largest: Int
  private let redirects: Bool
  private let result: FlutterResult
  private var received = Data()

  init(largest: Int, redirects: Bool, _ result: @escaping FlutterResult) {
    self.largest = largest
    self.redirects = redirects
    self.result = result
  }

  // Without the new request, the redirect itself is the answer, which is not 2xx.
  func urlSession(
    _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(redirects ? request : nil)
  }

  func urlSession(
    _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
  ) {
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    let wanted = (200..<300).contains(status) && response.expectedContentLength <= Int64(largest)
    completionHandler(wanted ? .allow : .cancel)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    received.append(data)
    if received.count > largest { dataTask.cancel() }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    let fetched = error == nil ? FlutterStandardTypedData(bytes: received) : nil
    DispatchQueue.main.async { self.result(fetched) }
  }
}
