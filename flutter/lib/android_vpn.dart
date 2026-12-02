// Android only. VPN Browser tabs on Android.
//
// Android's WebView has one proxy setting for the whole app, so every web
// view's loads go to the tab proxy here, which asks each connection for a
// proxy login. Each page answers with its kind ([proxyLoginOnAndroid]): a VPN
// tab with `vpn`, any other page with `direct`. VPN tabs share a WebView
// profile of their own (`VpnTabs.kt`), whose login and connections are kept
// apart from the default profile's, so one kind's login never goes out on the
// other kind's requests. `vpn` connections go unchanged to the Relay backend's
// proxy, which sends them out of WSL through NordVPN and applies the address
// rule; `direct` ones leave from the phone.
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:isolate';
import 'dart:typed_data';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_android/webview_flutter_android.dart';

import 'page_surface.dart';

const _browserChannel = MethodChannel('app.relay/browser');
const _realm = 'Relay tabs';
const _largestHead = 64 * 1024;

Future<void>? _proxyOn;

/// Before [controller]'s first load: the first time, turns on the tab proxy
/// for every web view in the app until it quits, then puts this web view into
/// the VPN profile without WebRTC. Throws when the phone's WebView cannot do
/// this; the tab then loads nothing.
Future<void> routeVpnTabOnAndroid(
  WebViewController controller,
  Uri backend,
) async {
  await (_proxyOn ??= () async {
    final port = await startTabProxy(backend);
    await _browserChannel.invokeMethod<void>('tabProxy', {'port': port});
  }());
  await _browserChannel.invokeMethod<void>('vpnPage', {
    'view': (controller.platform as AndroidWebViewController).webViewIdentifier,
    'script': noWebRtcScript,
  });
}

/// On Android, the answer a page gives the tab proxy's login: `vpn` for a VPN
/// tab, `direct` for any other page. Other login requests are refused, as
/// before. Null elsewhere.
void Function(HttpAuthRequest)? proxyLoginOnAndroid({required bool vpn}) =>
    defaultTargetPlatform == TargetPlatform.android
    ? (request) => request.realm == _realm
          ? request.onProceed(
              WebViewCredential(user: vpn ? 'vpn' : 'direct', password: ''),
            )
          : request.onCancel()
    : null;

/// Serves the tab proxy on a free loopback port, in an isolate of its own so
/// page traffic never waits on the app's frames, until the app quits; returns
/// the port. A connection without a known login gets 407. With `vpn`, its
/// bytes, the request head included, go unchanged to [backend]'s proxy and
/// back, or it gets 502 if the backend cannot be reached. With `direct`, a
/// CONNECT is tunnelled to its host, and a plain http request is sent there in
/// origin form; the connection ends with its answer. Destinations are never
/// logged.
Future<int> startTabProxy(Uri backend) async {
  final ready = ReceivePort();
  await Isolate.spawn(_serveTabProxy, (
    ready.sendPort,
    backend.host,
    backend.port,
  ), errorsAreFatal: false);
  return await ready.first as int;
}

Future<void> _serveTabProxy((SendPort, String, int) start) async {
  final (ready, backendHost, backendPort) = start;
  final server = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
  ready.send(server.port);
  await for (final client in server) {
    unawaited(_answer(client, backendHost, backendPort));
  }
}

Future<void> _answer(Socket client, String backendHost, int backendPort) async {
  final reading = StreamIterator<Uint8List>(client);
  try {
    final head = await _readHead(reading);
    if (head == null) return client.destroy();
    final (text, early) = head;
    final lines = _lines(text);
    final request = lines.first.split(' ');
    if (request.length != 3) return await _refuse(client, '400 Bad Request');
    final [method, target, version] = request;
    final rest = _rest(early, reading);
    switch (_login(lines.skip(1))) {
      case 'vpn':
        final backend = await _connect(backendHost, backendPort);
        if (backend == null) return await _refuse(client, '502 Bad Gateway');
        backend.add(latin1.encode(text));
        return await _pipe(client, rest, backend);
      case 'direct' when method == 'CONNECT':
        final at = Uri.tryParse('//$target');
        final site = at == null || !at.hasPort
            ? null
            : await _connect(at.host, at.port);
        if (site == null) return await _refuse(client, '502 Bad Gateway');
        client.add(
          latin1.encode('HTTP/1.1 200 Connection established\r\n\r\n'),
        );
        return await _pipe(client, rest, site);
      case 'direct':
        final at = Uri.tryParse(target);
        if (at == null || at.scheme != 'http' || at.host.isEmpty) {
          return await _refuse(client, '400 Bad Request');
        }
        final site = await _connect(at.host, at.port);
        if (site == null) return await _refuse(client, '502 Bad Gateway');
        final path = at.path.isEmpty ? '/' : at.path;
        site.add(
          _closing([
            '$method ${at.hasQuery ? '$path?${at.query}' : path} $version',
            ...lines.skip(1),
          ]),
        );
        return await _passResponse(client, rest, site);
      default:
        return await _refuse(
          client,
          '407 Proxy Authentication Required',
          'Proxy-Authenticate: Basic realm="$_realm"\r\n',
        );
    }
  } catch (_) {
    client.destroy();
  }
}

/// A message head read from [reading]: its text up to and with the blank line
/// after it, and the bytes that came after it. Null when the stream ends
/// first or the head grows past [_largestHead].
Future<(String, Uint8List)?> _readHead(
  StreamIterator<Uint8List> reading,
) async {
  final bytes = BytesBuilder(copy: false);
  var end = -1;
  while (end < 0) {
    if (bytes.length > _largestHead || !await reading.moveNext()) return null;
    bytes.add(reading.current);
    end = _headEnd(bytes.toBytes());
  }
  final all = bytes.takeBytes();
  return (latin1.decode(all.sublist(0, end)), all.sublist(end));
}

int _headEnd(Uint8List bytes) {
  for (var i = 3; i < bytes.length; i++) {
    if (bytes[i] == 10 &&
        bytes[i - 1] == 13 &&
        bytes[i - 2] == 10 &&
        bytes[i - 3] == 13) {
      return i + 1;
    }
  }
  return -1;
}

List<String> _lines(String head) =>
    head.split('\r\n').where((line) => line.isNotEmpty).toList();

/// [lines] as a head that ends its connection after one message, without the
/// headers about the connection to the proxy.
Uint8List _closing(Iterable<String> lines) => latin1.encode(
  [
    lines.first,
    ...lines.skip(1).where((line) {
      final name = line.split(':').first.trim().toLowerCase();
      return !name.startsWith('proxy-') &&
          name != 'connection' &&
          name != 'keep-alive';
    }),
    'Connection: close',
    '',
    '',
  ].join('\r\n'),
);

/// The user of a Basic `Proxy-Authorization` header, or null.
String? _login(Iterable<String> headers) {
  for (final line in headers) {
    final colon = line.indexOf(':');
    if (colon < 0 ||
        line.substring(0, colon).trim().toLowerCase() !=
            'proxy-authorization') {
      continue;
    }
    final value = line.substring(colon + 1).trim();
    if (!value.toLowerCase().startsWith('basic ')) return null;
    try {
      final pair = utf8.decode(base64.decode(value.substring(6).trim()));
      return pair.split(':').first;
    } on FormatException {
      return null;
    }
  }
  return null;
}

Stream<List<int>> _rest(
  Uint8List early,
  StreamIterator<Uint8List> reading,
) async* {
  if (early.isNotEmpty) yield early;
  while (await reading.moveNext()) {
    yield reading.current;
  }
}

Future<Socket?> _connect(String host, int port) async {
  try {
    return await Socket.connect(
      host,
      port,
      timeout: const Duration(seconds: 10),
    );
  } catch (_) {
    return null;
  }
}

Future<void> _refuse(Socket client, String status, [String more = '']) async {
  client.add(
    latin1.encode(
      'HTTP/1.1 $status\r\n${more}Content-Length: 0\r\nConnection: close\r\n\r\n',
    ),
  );
  await client.close();
  client.destroy();
}

/// Passes bytes both ways until both sides have finished.
Future<void> _pipe(
  Socket client,
  Stream<List<int>> fromClient,
  Socket other,
) async {
  await Future.wait([_copy(fromClient, other), _copy(other, client)]);
  client.destroy();
  other.destroy();
}

/// Passes a site's plain http answer back with a head that says the
/// connection ends, so the WebView never sends a request for another site on
/// it, even when the site keeps its own connection open.
Future<void> _passResponse(
  Socket client,
  Stream<List<int>> fromClient,
  Socket site,
) async {
  final sending = _copy(fromClient, site);
  final reading = StreamIterator<Uint8List>(site);
  final head = await _readHead(reading);
  if (head != null) {
    client.add(_closing(_lines(head.$1)));
    await _copy(_rest(head.$2, reading), client);
  }
  client.destroy();
  site.destroy();
  await sending;
}

Future<void> _copy(Stream<List<int>> from, Socket to) async {
  try {
    await to.addStream(from);
    await to.close();
  } catch (_) {
    to.destroy();
  }
}
