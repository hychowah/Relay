import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/browser_connection.dart';
import 'package:relay_flutter/pages/page_surface.dart';
import 'package:relay_flutter/relay_api.dart';

class FakeBrowser with BrowserSurface {
  @override
  Future<Json> read() async => {'text': 'Page text'};
  @override
  Future<Json> loadTranscript() async => {
    'url': 'u',
    'title': 'Video',
    'language': 'English',
    'text': '[0:01] First\n[0:40] Second',
  };
  @override
  Future<Json> readForm() async => {
    'fields': [
      {'id': 'f1', 'type': 'email'},
    ],
  };
  @override
  Future<Json> fillForm(String token, List<Object?> fields) async => {
    'token': token,
    'filled': fields.length,
  };
  @override
  Future<Json> copyImage(String id) async => {
    'name': id,
    // Past the socket's old 256 KB limit.
    'file': 'A' * (400 * 1024),
  };
  @override
  Future<double?> playbackTime() async => null;
  @override
  Future<void> navigate(String text, {bool restoring = false}) async {}
}

void main() {
  test('the Browser socket answers each kind of request', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    final peer = Completer<WebSocket>();
    late Map<String, String> registration;
    server.listen((request) async {
      registration = request.uri.queryParameters;
      peer.complete(await WebSocketTransformer.upgrade(request));
    });
    final connection = BrowserConnection(
      Uri.parse('http://127.0.0.1:${server.port}'),
      'session',
      (tabId) async => ['tab', 'hidden'].contains(tabId)
          ? FakeBrowser()
          : throw StateError('The requested browser tab is closed.'),
      (tabId) async => tabId == 'tab'
          ? FakeBrowser()
          : throw StateError('Show that tab on screen first.'),
      (_) {},
      windowId: 'window',
      screen: (app, token) async => '$app/$token',
    );
    addTearDown(connection.close);
    await connection.connect();
    final socket = await peer.future;
    expect(registration, {'session': 'session', 'window': 'window'});
    final replies = StreamIterator(
      socket.map((raw) => jsonDecode(raw as String) as Map),
    );
    Future<Map> ask(Map request) async {
      socket.add(jsonEncode(request));
      await replies.moveNext();
      return replies.current;
    }

    expect(
      await ask({
        'type': 'screen',
        'id': '0',
        'appId': 'room',
        'viewToken': 'initial',
      }),
      {'id': '0', 'data': 'room/initial'},
    );
    expect(await ask({'type': 'read', 'id': '1', 'tabId': 'tab'}), {
      'id': '1',
      'data': {'text': 'Page text'},
    });
    final page = await ask({
      'type': 'transcript',
      'id': '2',
      'tabId': 'tab',
      'offset': 13,
    });
    expect(page['data'], {
      'url': 'u',
      'title': 'Video',
      'language': 'English',
      'offset': 13,
      'totalLength': 26,
      'text': '[0:40] Second',
    });
    expect((await ask({'type': 'form', 'id': '4', 'tabId': 'tab'}))['data'], {
      'fields': [
        {'id': 'f1', 'type': 'email'},
      ],
    });
    expect(
      (await ask({
        'type': 'fill',
        'id': '5',
        'tabId': 'tab',
        'token': 'read-1',
        'fields': [
          {'id': 'f1', 'value': 'ada@example.com'},
        ],
      }))['data'],
      {'token': 'read-1', 'filled': 1},
    );
    final copy = await ask({
      'type': 'copyImage',
      'id': '7',
      'tabId': 'tab',
      'imageId': 'image-1',
    });
    expect(copy['data']['name'], 'image-1');
    expect((copy['data']['file'] as String).length, 400 * 1024);
    // A tab off screen is read, but its form is neither read nor filled, and
    // its images are not copied.
    expect(
      (await ask({'type': 'read', 'id': '6', 'tabId': 'hidden'}))['data'],
      {'text': 'Page text'},
    );
    for (final type in ['form', 'fill', 'copyImage']) {
      expect(await ask({'type': type, 'id': type, 'tabId': 'hidden'}), {
        'id': type,
        'error': 'Show that tab on screen first.',
      });
    }
    expect(await ask({'type': 'transcript', 'id': '3', 'tabId': 'gone'}), {
      'id': '3',
      'error': 'The requested browser tab is closed.',
    });
  });

  test('a link that goes silent without closing is replaced', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    final links = <WebSocket>[];
    final replies = <Object?>[];
    server.listen((request) async {
      final link = await WebSocketTransformer.upgrade(request);
      links.add(link);
      // A Dart socket answers pings only while read; Relay's always does.
      link.listen((raw) => replies.add(jsonDecode(raw as String)));
    });
    // Stands in for the hops between the app and Relay. Once silenced, a
    // connection passes nothing either way and is never closed, as when a
    // device sleeps through a restart at the far end.
    final pipe = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
    final silencers = <void Function()>[];
    final sockets = <Socket>[];
    addTearDown(() async {
      for (final socket in sockets) {
        socket.destroy();
      }
      await pipe.close();
    });
    pipe.listen((app) async {
      final relay = await Socket.connect(
        InternetAddress.loopbackIPv4,
        server.port,
      );
      sockets.addAll([app, relay]);
      var passing = true;
      silencers.add(() => passing = false);
      app.listen((data) => passing ? relay.add(data) : null);
      relay.listen((data) => passing ? app.add(data) : null);
    });
    Future<void> waitFor(bool Function() done) async {
      for (var i = 0; i < 100 && !done(); i++) {
        await Future<void>.delayed(const Duration(milliseconds: 50));
      }
      expect(done(), isTrue);
    }

    final linked = <bool>[];
    final connection = BrowserConnection(
      Uri.parse('http://127.0.0.1:${pipe.port}'),
      'session',
      (_) async => FakeBrowser(),
      (_) async => FakeBrowser(),
      linked.add,
      windowId: 'window',
      screen: (_, _) async => throw StateError('Unavailable'),
      pingInterval: const Duration(milliseconds: 100),
    );
    addTearDown(connection.close);
    await connection.connect();
    await waitFor(() => links.length == 1);
    // A live link answers its pings and stays.
    await Future<void>.delayed(const Duration(milliseconds: 600));
    expect(linked, [true]);

    for (final silence in silencers) {
      silence();
    }
    await waitFor(() => links.length == 2);
    links.last.add(jsonEncode({'type': 'read', 'id': '1', 'tabId': 'tab'}));
    await waitFor(() => replies.isNotEmpty);
    expect(replies, [
      {
        'id': '1',
        'data': {'text': 'Page text'},
      },
    ]);
    expect(linked, [true, false, true]);
  });

  test(
    'a fill sends values only to a page that still holds the read\'s token',
    () async {
      final calls = <String>[];
      var pageToken = 'read-1';
      Future<Json> forms(String action, [Json? request]) async {
        calls.add(action);
        return action == 'token'
            ? {'token': pageToken}
            : {'filled': (request!['fields'] as List).length};
      }

      final fields = [
        {'id': 'f1', 'value': 'ada@example.com'},
      ];
      expect(await fillReadForm(forms, 'read-1', fields), {'filled': 1});
      expect(calls, ['token', 'fill']);

      // A page reached since the read, as by Back, holds no token or another.
      calls.clear();
      pageToken = 'read-2';
      await expectLater(
        fillReadForm(forms, 'read-1', fields),
        throwsA(
          isA<StateError>().having(
            (error) => error.message,
            'message',
            'The page changed since browser.form; read the form again.',
          ),
        ),
      );
      expect(calls, ['token'], reason: 'the values never reach the page');

      // The fill script's own refusal reaches the agent as an error.
      Future<Json> refusing(String action, [Json? request]) async =>
          action == 'token'
          ? {'token': 'read-1'}
          : {
              'error':
                  'The page changed since browser.form; read the form again.',
            };
      await expectLater(
        fillReadForm(refusing, 'read-1', fields),
        throwsA(isA<StateError>()),
      );
    },
  );
}
