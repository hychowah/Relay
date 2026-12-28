import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:relay_flutter/pages/page_surface.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/pages/web_page.dart';
import 'package:webview_flutter_platform_interface/webview_flutter_platform_interface.dart';

import 'support/web_platform.dart';

void main() {
  const mail = 'https://8.8.8.8/mail#inbox';

  testWidgets('a recorded bug says how far a load that hangs got', (
    tester,
  ) async {
    final platform = TestWebPlatform();
    WebViewPlatform.instance = platform;
    final api = RelayApi(
      Uri.parse('http://relay.test'),
      client: MockClient((_) async => http.Response('[]', 200)),
    );
    final recorder = api.recorder = BugRecorder();
    final page = createWebPage(
      PageSpec(
        id: 'tab',
        appId: 'browser',
        name: 'Browser',
        sessionId: 'session',
        relayOrigin: api.origin,
      ),
      (_) {},
      history: api,
    );
    await tester.pump();
    final controller = platform.controller;
    List<Json> loads() => [
      for (final event in recorder.events)
        if ('${event['kind']}'.startsWith('load ')) event,
    ];
    Iterable<Object?> kinds() => loads().map((event) => event['kind']);

    // A recording started during a load still says how long it has taken.
    controller.delegate.started(mail);
    await tester.pump(const Duration(seconds: 6));
    recorder.start();
    expect(loads(), isEmpty);

    // The site has not answered, and the page before does not either.
    await tester.pump(const Duration(seconds: 4));
    await tester.pump(const Duration(seconds: 4));
    expect(loads().single, {
      'at': anything,
      'type': 'page',
      'tab': 'Browser',
      'kind': 'load waiting',
      'url': mail,
      'afterMs': isA<int>(),
      'percent': 0,
      'page': 'no answer',
    });

    // The page is there but a file is not; only known fields are kept.
    controller.load = {
      'address': 'https://8.8.8.8/mail',
      'state': 'interactive',
      'answeredMs': 210,
      'filesLoaded': 41,
      'filesWaiting': 1,
      'waitingFor': ['script https://8.8.8.8/${'x' * 300}', 7],
      'made up': 'y',
    };
    await tester.pump(const Duration(seconds: 1));
    await tester.pump();
    expect(loads().last['page'], {
      'address': 'https://8.8.8.8/mail',
      'state': 'interactive',
      'answeredMs': 210,
      'filesLoaded': 41,
      'filesWaiting': 1,
      'waitingFor': ['script https://8.8.8.8/${'x' * 300}'.substring(0, 200)],
    });

    // Relay closing the page during the load is not a finish.
    page.dispose();
    expect(kinds(), ['load waiting', 'load waiting', 'load cut off']);
    await tester.pump(const Duration(seconds: 20));
    expect(loads(), hasLength(3));
  });

  testWidgets('a load that finishes is noted at its start and end only, and '
      'the background says how far one that hangs got', (tester) async {
    final platform = TestWebPlatform();
    WebViewPlatform.instance = platform;
    final api = RelayApi(
      Uri.parse('http://relay.test'),
      client: MockClient((_) async => http.Response('[]', 200)),
    );
    final recorder = api.recorder = BugRecorder()..start();
    final page = createWebPage(
      PageSpec(
        id: 'tab',
        appId: 'browser',
        name: 'Browser',
        sessionId: 'session',
        relayOrigin: api.origin,
      ),
      (_) {},
      history: api,
    );
    addTearDown(page.dispose);
    await tester.pump();
    platform.controller.delegate.started(mail);
    platform.controller.delegate.finished(mail);
    await tester.pump();
    await tester.pump(const Duration(seconds: 20));
    Iterable<Object?> loads() => recorder.events
        .map((event) => event['kind'])
        .where((kind) => '$kind'.startsWith('load '));
    expect(loads(), ['load started', 'load finished']);

    recorder.keepRecent();
    addTearDown(recorder.stop);
    platform.controller.delegate.started(mail);
    await tester.pump(const Duration(seconds: 5));
    await tester.pump(const Duration(seconds: 4));
    expect(loads(), ['load started', 'load waiting']);
  });
}
