import 'dart:io';

import 'package:flutter/foundation.dart';

import '../relay_api.dart';

/// How a Browser tab's pages reach websites. A page keeps its route for its
/// whole life: a tab changes route only by getting a new page (`Workspace`).
/// Each route has its own address rule ([browserUrl]);
/// `routed_web_view.dart` sets a page's route up on each platform.
enum BrowserRoute {
  /// The device's own network.
  device,

  /// Out of WSL through the Relay backend and NordVPN, where `vpnTabsOpen`.
  vpn,

  /// The backend computer's localhost pages. Mac and Android reach them
  /// through the backend's proxy, as `relay.localhost`. Windows loads them
  /// directly, by the address each link has. Only the user opens one ([of]).
  local;

  /// The address at which this route loads and shows [url]. Windows keeps a
  /// local address as it is, since a server may accept only its own name.
  Uri displayAddress(Uri url) =>
      this == local &&
          defaultTargetPlatform != TargetPlatform.windows &&
          _localHosts.contains(url.host)
      ? url.replace(host: _localName)
      : url;

  /// The route of a tab that opens [url]. A shared file's address
  /// ([isSharedFileAddress]) gets [device], which always reaches Relay. A
  /// local address gets [local] when [local] says the user opened it by
  /// typing or following a link in chat, in an app's tab or in a local
  /// page. Anything else gets [vpn] or [device], whose rule refuses local
  /// addresses, so a public page's link to one stays refused.
  static BrowserRoute of(Uri url, {required bool vpn, required bool local}) =>
      isSharedFileAddress(url)
      ? BrowserRoute.device
      : local &&
            _localHosts.contains(url.host) &&
            (defaultTargetPlatform == TargetPlatform.macOS ||
                defaultTargetPlatform == TargetPlatform.windows ||
                defaultTargetPlatform == TargetPlatform.android)
      ? BrowserRoute.local
      : vpn
      ? BrowserRoute.vpn
      : BrowserRoute.device;
}

/// The address at which Relay shows the user the file at absolute [path] on
/// the computer that runs it. The Files app's rules decide what opens there:
/// only files in the shared folders, never as anything a browser runs.
Uri sharedFileAddress(String path) => relayOrigin.replace(
  pathSegments: ['files', ...path.split('/').where((part) => part.isNotEmpty)],
);

/// Whether [url] is a shared file's address ([sharedFileAddress]).
bool isSharedFileAddress(Uri url) =>
    url.scheme == relayOrigin.scheme &&
    url.host == relayOrigin.host &&
    url.port == relayOrigin.port &&
    url.path.startsWith('/files/');

/// The name a Mac or Android local tab opens the backend computer's localhost
/// by; macOS never sends `localhost` or `127.0.0.1` to a proxy. The Relay
/// backend's proxy maps it (server/browser-proxy.ts). Windows resolves any
/// `.localhost` name to its own loopback, so tabs saved by it still load.
const _localName = 'relay.localhost';
const _localHosts = {'localhost', '127.0.0.1', _localName};

/// The address [text] means, typed or a link: the address it names, or else a
/// search for it.
Uri browserAddress(String text) =>
    namedAddress(text) ??
    Uri.parse(
      'https://www.google.com/search?q=${Uri.encodeQueryComponent(text.trim())}',
    );

/// The web address [text] names, or null when it is a search: a local host
/// without a scheme gets http, which local servers use, another name https.
/// Text that does not parse as an address, such as a half-typed one, is a
/// search, since the toolbar's search asks this on every edit.
Uri? namedAddress(String text) {
  final value = text.trim();
  final local = Uri.tryParse('http://$value');
  return value.contains('://')
      ? Uri.tryParse(value)
      : _localHosts.contains(local?.host)
      ? local
      : RegExp(
          r'^[\w.-]+\.[a-z]{2,}([/:?#]|$)',
          caseSensitive: false,
        ).hasMatch(value)
      ? Uri.tryParse('https://$value')
      : null;
}

/// What [text], typed or a link, opens in a Browser tab on [route]; throws
/// with the reason when the route's rule refuses it. A local tab opens only
/// local addresses ([BrowserRoute.displayAddress]); the other routes only
/// public websites, and a device tab also Relay's shared files, which Relay
/// itself guards.
///
/// Main-frame navigation guard only. webview_flutter has no subresource
/// interception, so this is not network isolation. A VPN tab's names are
/// looked up in WSL, where the Relay backend's proxy applies the same rule;
/// its address literals and localhost, which need no lookup, are checked here.
Future<Uri> browserUrl(String text, BrowserRoute route) async {
  final uri = browserAddress(text);
  if (!['https', 'http'].contains(uri.scheme) ||
      uri.host.isEmpty ||
      uri.userInfo.isNotEmpty) {
    throw Exception('Use a public HTTP or HTTPS website.');
  }
  if (route == BrowserRoute.device && isSharedFileAddress(uri)) return uri;
  if (route == BrowserRoute.local) {
    if (!_localHosts.contains(uri.host) || isSharedFileAddress(uri)) {
      throw Exception('A local tab opens only localhost pages.');
    }
    return route.displayAddress(uri);
  }
  // Browsers read a host that ends in a number as an IPv4 address, also in
  // spellings such as 127.1, 2130706433 or 0x7f000001; only plain dotted
  // decimal is accepted, so the rule below sees the address the browser uses.
  final host = uri.host.endsWith('.')
      ? uri.host.substring(0, uri.host.length - 1)
      : uri.host;
  if (RegExp(
        r'(^|\.)(\d+|0x[0-9a-f]*)$',
        caseSensitive: false,
      ).hasMatch(host) &&
      !RegExp(r'^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$').hasMatch(host)) {
    throw Exception('Use a public HTTP or HTTPS website.');
  }
  if (route == BrowserRoute.vpn &&
      InternetAddress.tryParse(host) == null &&
      host != 'localhost') {
    return uri;
  }
  final addresses = await InternetAddress.lookup(uri.host);
  bool privateAddress(InternetAddress address) {
    final b = address.rawAddress;
    if (address.isLoopback || address.isLinkLocal || address.isMulticast) {
      return true;
    }
    if (address.type == InternetAddressType.IPv4) {
      return b[0] == 0 ||
          b[0] == 10 ||
          b[0] == 127 ||
          b[0] >= 224 ||
          (b[0] == 169 && b[1] == 254) ||
          (b[0] == 172 && b[1] >= 16 && b[1] <= 31) ||
          (b[0] == 192 && b[1] == 168) ||
          (b[0] == 100 && b[1] >= 64 && b[1] <= 127);
    }
    return b.every((n) => n == 0) ||
        (b[0] & 0xfe) == 0xfc ||
        (b.take(10).every((n) => n == 0) && b[10] == 255 && b[11] == 255);
  }

  if (addresses.isEmpty || addresses.any(privateAddress)) {
    throw Exception('Public browser tabs cannot open private addresses.');
  }
  return uri;
}

/// Whether a Browser page on [route], or its popup, may load [url] in its
/// main frame: a local page only by the address [browserUrl] gives it.
Future<bool> pageAllowed(String url, BrowserRoute route) async {
  if (url == 'about:blank') return true;
  final uri = Uri.tryParse(url);
  if (!['https', 'http'].contains(uri?.scheme)) return false;
  try {
    return await browserUrl(url, route) == uri;
  } catch (_) {
    return false;
  }
}
