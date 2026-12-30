import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/foundation.dart'
    show TargetPlatform, defaultTargetPlatform;

import 'browser_route.dart';

/// A fetch Relay makes for a Browser tab, such as its site icon or a copied
/// image: over the tab's own route (on the Mac `WKWebView.tabFetches` in
/// BrowserFetch.swift; elsewhere [fetchDirectly], through the backend's proxy
/// for a VPN tab or an Android local tab), with no cookies, only a 2xx answer,
/// at most [largest] bytes within 15 s; null on any failure. It applies no
/// address rule: a caller whose bytes leave Relay's own listings checks
/// `pageAllowed` first, and
/// turns off `followRedirects`, since that check never sees where a redirect
/// leads.
typedef TabFetch = Future<Uint8List?> Function(
  Uri url, {
  required int largest,
  bool followRedirects,
});

/// HTTP requests made outside the web view use the same route as the page.
/// Windows resolves local pages directly. Android reaches them through the
/// backend, with the local login on both plain requests and CONNECT.
HttpClient tabHttpClient(BrowserRoute route, Uri backend, Duration timeout) {
  final client = HttpClient()..connectionTimeout = timeout;
  final local =
      route == BrowserRoute.local &&
      defaultTargetPlatform == TargetPlatform.android;
  if (route == BrowserRoute.vpn || local) {
    // Dart's proxy syntax requires a nonempty password. Only the name matters.
    final login = local ? 'local:relay@' : '';
    client.findProxy = (_) => 'PROXY $login${backend.host}:${backend.port}';
  }
  return client;
}

/// The [TabFetch] off the Mac.
Future<Uint8List?> fetchDirectly(
  Uri url, {
  required int largest,
  bool followRedirects = true,
  required BrowserRoute route,
  required Uri backend,
}) async {
  const within = Duration(seconds: 15);
  final client = tabHttpClient(route, backend, within);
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
