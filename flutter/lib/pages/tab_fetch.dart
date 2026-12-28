import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

/// A fetch Relay makes for a Browser tab, such as its site icon or a copied
/// image: over the tab's own route (on the Mac `WKWebView.tabFetches` in
/// BrowserFetch.swift; elsewhere [fetchDirectly], through the backend's proxy
/// for a VPN tab), with no cookies, only a 2xx answer, at most [largest] bytes
/// within 15 s; null on any failure. It applies no address rule: a caller
/// whose bytes leave Relay's own listings checks `pageAllowed` first, and
/// turns off `followRedirects`, since that check never sees where a redirect
/// leads.
typedef TabFetch = Future<Uint8List?> Function(
  Uri url, {
  required int largest,
  bool followRedirects,
});

/// The [TabFetch] off the Mac: through the HTTP proxy at [proxy]'s host and
/// port when given, else on this device's own network.
Future<Uint8List?> fetchDirectly(
  Uri url, {
  required int largest,
  bool followRedirects = true,
  Uri? proxy,
}) async {
  const within = Duration(seconds: 15);
  final client = HttpClient()..connectionTimeout = within;
  if (proxy != null) {
    client.findProxy = (_) => 'PROXY ${proxy.host}:${proxy.port}';
  }
  try {
    return await () async {
      final request = await client.getUrl(url);
      request.followRedirects = followRedirects;
      final response = await request.close();
      if (response.statusCode < 200 || response.statusCode > 299) return null;
      final bytes = BytesBuilder(copy: false);
      await for (final chunk in response) {
        bytes.add(chunk);
        if (bytes.length > largest) return null;
      }
      return bytes.takeBytes();
    }().timeout(within);
  } catch (_) {
    return null;
  } finally {
    client.close(force: true);
  }
}
