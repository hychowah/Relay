import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/pages/android_vpn.dart';
import 'package:relay_flutter/pages/browser_route.dart';
import 'package:webview_flutter/webview_flutter.dart';

// The tab proxy, through its port, against a stand-in backend proxy and site
// on loopback.
void main() {
  late ServerSocket backend, site;
  final backendGot = <String>[], siteGot = <String>[];
  late int proxy;

  // Answers each connection's first chunk with [reply] and records all it
  // receives once the connection ends; with [keepOpen], like a site that
  // ignores `Connection: close`, it closes only after the other side does.
  Future<ServerSocket> standIn(
    List<String> got,
    String reply, {
    bool keepOpen = false,
  }) async {
    final server = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
    server.listen((socket) {
      final all = <int>[];
      socket.listen(
        (bytes) {
          if (all.isEmpty) {
            socket.add(latin1.encode(reply));
            if (!keepOpen) socket.close();
          }
          all.addAll(bytes);
        },
        onDone: () {
          got.add(latin1.decode(all));
          socket.destroy();
        },
      );
    });
    return server;
  }

  // Sends [request] through [port] and returns what comes back, until the
  // proxy closes or the answer ends with [until].
  Future<String> send(String request, {int? port, String? until}) async {
    final socket = await Socket.connect(
      InternetAddress.loopbackIPv4,
      port ?? proxy,
    );
    final answer = StringBuffer();
    final done = Completer<void>();
    socket.listen((bytes) {
      answer.write(latin1.decode(bytes));
      if (until != null && '$answer'.endsWith(until)) done.complete();
    }, onDone: () => done.isCompleted ? null : done.complete());
    socket.add(latin1.encode(request));
    await done.future.timeout(const Duration(seconds: 5));
    socket.destroy();
    return '$answer';
  }

  // Waits until a stand-in has recorded a finished connection.
  Future<void> settled(List<String> got) async {
    for (var i = 0; i < 100 && got.isEmpty; i++) {
      await Future<void>.delayed(const Duration(milliseconds: 20));
    }
  }

  String login(String user) =>
      'Proxy-Authorization: Basic ${base64.encode(utf8.encode('$user:'))}';

  setUpAll(() async {
    backend = await standIn(
      backendGot,
      'HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n',
    );
    site = await standIn(siteGot, 'HTTP/1.1 200 OK\r\n\r\nfrom the site');
    proxy = await startTabProxy(Uri.parse('http://127.0.0.1:${backend.port}'));
  });
  tearDownAll(() async {
    await backend.close();
    await site.close();
  });
  setUp(() {
    backendGot.clear();
    siteGot.clear();
  });

  test('a connection without a known login is asked for one', () async {
    for (final extra in ['', '${login('someone')}\r\n']) {
      final answer = await send(
        'CONNECT example.com:443 HTTP/1.1\r\n$extra\r\n',
      );
      expect(answer, startsWith('HTTP/1.1 407 '));
      expect(answer, contains('Proxy-Authenticate: Basic realm="Relay tabs"'));
    }
    expect(backendGot, isEmpty);
    expect(siteGot, isEmpty);
  });

  test('a page answers the login with its kind on Android', () {
    debugDefaultTargetPlatformOverride = TargetPlatform.android;
    final answers = <String>[];
    void ask(BrowserRoute route, String realm) => proxyLoginOnAndroid(route)!(
      HttpAuthRequest(
        host: '127.0.0.1',
        realm: realm,
        onProceed: (login) => answers.add(login.user),
        onCancel: () => answers.add('cancelled'),
      ),
    );
    ask(BrowserRoute.vpn, 'Relay tabs');
    ask(BrowserRoute.local, 'Relay tabs');
    ask(BrowserRoute.device, 'Relay tabs');
    ask(BrowserRoute.local, 'A site');
    debugDefaultTargetPlatformOverride = TargetPlatform.macOS;
    expect(proxyLoginOnAndroid(BrowserRoute.vpn), isNull);
    debugDefaultTargetPlatformOverride = null;
    expect(answers, ['vpn', 'local', 'direct', 'cancelled']);
  });

  for (final (user, host) in [
    ('vpn', 'example.com'),
    ('local', 'relay.localhost'),
  ]) {
    test('a $user form goes unchanged to the backend, answer and all', () async {
      final request =
          'POST http://$host/form?x=1 HTTP/1.1\r\n'
          'Host: $host\r\nOrigin: http://$host\r\n${login(user)}\r\nContent-Length: 4\r\n\r\nbody';
      final answer = await send(request);
      expect(answer, startsWith('HTTP/1.1 503 '));
      await settled(backendGot);
      expect(backendGot, [request]);
      expect(siteGot, isEmpty);
    });

    test(
      'a $user connection gets 502 when the backend cannot be reached',
      () async {
        final closed = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
        final port = closed.port;
        await closed.close();
        final other = await startTabProxy(Uri.parse('http://127.0.0.1:$port'));
        final answer = await send(
          'CONNECT $host:443 HTTP/1.1\r\n${login(user)}\r\n\r\n',
          port: other,
        );
        expect(answer, startsWith('HTTP/1.1 502 '));
      },
    );
  }

  test('a direct CONNECT is tunnelled to its host', () async {
    final socket = await Socket.connect(InternetAddress.loopbackIPv4, proxy);
    final received = StreamController<String>();
    socket.listen(
      (bytes) => received.add(latin1.decode(bytes)),
      onDone: received.close,
    );
    final chunks = StreamIterator(received.stream);
    socket.add(
      latin1.encode(
        'CONNECT 127.0.0.1:${site.port} HTTP/1.1\r\n${login('direct')}\r\n\r\n',
      ),
    );
    expect(await chunks.moveNext(), isTrue);
    expect(chunks.current, 'HTTP/1.1 200 Connection established\r\n\r\n');
    socket.add(latin1.encode('hello'));
    final rest = StringBuffer();
    while (await chunks.moveNext()) {
      rest.write(chunks.current);
    }
    socket.destroy();
    expect(rest.toString(), 'HTTP/1.1 200 OK\r\n\r\nfrom the site');
    await settled(siteGot);
    expect(siteGot, ['hello']);
    expect(backendGot, isEmpty);
  });

  test('a direct plain http request reaches its host in origin form', () async {
    final answer = await send(
      'GET http://127.0.0.1:${site.port}/page?q=1 HTTP/1.1\r\n'
      'Host: 127.0.0.1:${site.port}\r\n${login('direct')}\r\n'
      'Proxy-Connection: keep-alive\r\nConnection: keep-alive\r\n\r\n',
    );
    expect(answer, 'HTTP/1.1 200 OK\r\nConnection: close\r\n\r\nfrom the site');
    await settled(siteGot);
    expect(siteGot, [
      'GET /page?q=1 HTTP/1.1\r\n'
          'Host: 127.0.0.1:${site.port}\r\nConnection: close\r\n\r\n',
    ]);
    expect(backendGot, isEmpty);
  });

  test('a direct plain http answer always ends its connection', () async {
    final got = <String>[];
    final open = await standIn(
      got,
      'HTTP/1.1 200 OK\r\nConnection: keep-alive\r\n'
      'Keep-Alive: timeout=5\r\nContent-Length: 4\r\n\r\nbody',
      keepOpen: true,
    );
    final answer = await send(
      'GET http://127.0.0.1:${open.port}/ HTTP/1.1\r\n'
      'Host: 127.0.0.1:${open.port}\r\n${login('direct')}\r\n\r\n',
      until: 'body',
    );
    await open.close();
    expect(
      answer,
      'HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\nbody',
    );
  });
}
