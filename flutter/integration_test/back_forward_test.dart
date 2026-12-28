// Check on Windows and the Mac that a Browser tab's back-forward list
// survives its page (lib/pages/back_forward_list.dart), with real web views. A
// loopback server stands in for a website. Run it on the Mac with
// `npm run test:mac -- back_forward_test.dart`, and on Windows from a copy of
// flutter/ on the Windows drive with `flutter test
// integration_test/back_forward_test.dart -d windows`. It needs no Relay
// server, and its folders are temporary.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/pages/browser_route.dart';
import 'package:relay_flutter/pages/page_surface.dart';
import 'package:relay_flutter/tab_files.dart';
import 'package:relay_flutter/pages/web_page.dart';
import 'package:relay_flutter/pages/windows_web_view.dart';
import 'package:relay_flutter/workspace.dart';

import '../test/support/fixture.dart';

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('a reopened tab goes Back and Forward as before', (tester) async {
    if (Platform.isWindows) {
      final data = await Directory.systemTemp.createTemp('relay-webview-test.');
      await registerWindowsWebView(data.path);
    } else {
      expect(Platform.isMacOS, isTrue, reason: 'Run on Windows or macOS.');
    }

    final served = <String>[];
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    server.listen((request) {
      if (request.uri.path != '/favicon.ico') {
        served.add('${request.method} ${request.uri.path}');
      }
      if (request.uri.path == '/moved') {
        request.response.redirect(Uri.parse('/f'), status: 303);
        return;
      }
      // Never answered, so the page that asks for it never finishes.
      if (request.uri.path == '/never.png') return;
      final unfinished =
          request.method == 'POST' && request.uri.path == '/unfinished';
      request.response
        ..headers.contentType = ContentType.html
        ..write(
          '<title>Page ${request.uri.path}</title>'
          '<form method="post" action="/sent"><input name="field"></form>'
          '${unfinished ? '<img src="/never.png">' : ''}',
        )
        ..close();
    });
    final relay = Platform.isMacOS
        ? await _tunnel(server.port)
        : Uri.parse('http://127.0.0.1:9');
    final origin = 'relay.localhost:${server.port}';

    // The tab must be in the session for its file to be kept.
    final f = Fixture(
      session: {
        'active': 0,
        'tabs': [
          {'id': 'tab', 'appId': 'browser', 'url': 'http://$origin/a'},
        ],
      },
    );
    addTearDown(f.w.dispose);
    final folder = await Directory.systemTemp.createTemp('relay-lists.');
    // On Windows the last list may still be on its way to its file.
    addTearDown(
      () => Future.delayed(
        const Duration(seconds: 1),
        () => folder.delete(recursive: true),
      ),
    );
    final lists = await TabFiles.open(
      f.w,
      () => f.w.sessionTabIds,
      folder,
      'list',
    );

    final reads = <String>[];
    Future<PageSurface> open({bool startPage = false}) async {
      final page = createWebPage(
        PageSpec(
          id: 'tab',
          appId: 'browser',
          name: 'Browser',
          sessionId: 'back-forward-check',
          relayOrigin: relay,
          route: BrowserRoute.local,
          startPage: startPage,
        ),
        (_) {},
        onRead: (_, _, read) => reads.add(read['title'] as String),
        backForwardLists: lists,
      );
      await tester.pumpWidget(MaterialApp(home: Scaffold(body: page.widget)));
      await page.ready.timeout(const Duration(seconds: 20));
      return page;
    }

    Future<void> settle(bool Function() done, String what) async {
      for (var i = 0; i < 50 && !done(); i++) {
        await tester.pump(const Duration(milliseconds: 100));
        await Future<void>.delayed(const Duration(milliseconds: 100));
      }
      expect(done(), isTrue, reason: what);
    }

    Future<void> go(PageSurface page, String action, String to) async {
      await page.browser!.browserAction(action);
      await settle(
        () =>
            Uri.parse(page.url) == Uri.parse('http://$origin$to') &&
            page.browser!.loadProgress.value == null,
        '$action to $to, not ${page.url}',
      );
      expect(
        (await page.browser!.read())['title'],
        'Page ${to.split('#').first}',
      );
    }

    // Lets the list reach its file, then opens the tab anew at [address].
    Future<PageSurface> reopen(PageSurface page, String address) async {
      await tester.pump(const Duration(seconds: 1));
      await Future<void>.delayed(const Duration(seconds: 1));
      page.dispose();
      final next = await open();
      served.clear();
      reads.clear();
      final watch = Stopwatch()..start();
      await next.browser!.navigate('http://$origin$address', restoring: true);
      debugPrint('Reopened $address in ${watch.elapsedMilliseconds} ms.');
      expect(next.url, 'http://$origin$address');
      return next;
    }

    var page = await open(startPage: true);
    for (final path in ['/a', '/b', '/b#part', '/c', '/d']) {
      if (path.contains('#')) {
        await (page as dynamic).controller.runJavaScript(
          "location.hash = 'part'",
        );
        await settle(() => page.url.endsWith('#part'), 'the hash changes');
      } else {
        await page.browser!.navigate('$origin$path');
      }
    }
    await go(page, 'back', '/c');

    // In the middle of the list, only the current page loads.
    page = await reopen(page, '/c');
    // The Mac may take it from its cache.
    expect(
      served,
      anyOf(
        equals(['GET /c']),
        Platform.isMacOS ? isEmpty : equals(['GET /c']),
      ),
    );
    expect(reads, ['Page /c']);
    expect(page.browser!.canGoForward, isTrue);
    await go(page, 'back', '/b#part');

    // At a #fragment of the entry before.
    page = await reopen(page, '/b#part');
    expect(
      served,
      anyOf(
        equals(['GET /b']),
        Platform.isMacOS ? isEmpty : equals(['GET /b']),
      ),
    );
    await go(page, 'back', '/b');
    await go(page, 'back', '/a');
    expect(
      page.browser!.canGoBack,
      isFalse,
      reason: 'No start page behind it.',
    );

    // At the first entry, then forward through all of them.
    page = await reopen(page, '/a');
    expect(page.browser!.canGoBack, isFalse);
    for (final path in ['/b', '/b#part', '/c', '/d']) {
      await go(page, 'forward', path);
    }
    expect(page.browser!.canGoForward, isFalse);

    // The entry before a #fragment that ends the list, one shared document.
    await page.browser!.navigate('$origin/e');
    await (page as dynamic).controller.runJavaScript("location.hash = 'end|1'");
    await settle(() => page.url.contains('#end'), 'the hash changes');
    await go(page, 'back', '/e');
    page = await reopen(page, '/e');
    expect((await page.browser!.read())['title'], 'Page /e');
    await go(page, 'forward', '/e#end|1');

    // A form that a redirect answers leaves a page like any other.
    await (page as dynamic).controller.runJavaScript(
      "document.forms[0].action = '/moved'; document.forms[0].submit()",
    );
    await settle(() => page.title == 'Page /f', 'the form is sent');
    page = await reopen(page, '/f');
    await go(page, 'back', '/e#end|1');

    // A form's result: reopening the tab must not send the form again. The
    // Mac cannot keep such a list, so there Back is off.
    await (page as dynamic).controller.runJavaScript(
      'document.forms[0].submit()',
    );
    await settle(() => page.title == 'Page /sent', 'the form is sent');
    expect(served.last, 'POST /sent');
    page = await reopen(page, '/sent');
    expect(served, ['GET /sent']);
    expect((await page.browser!.read())['title'], 'Page /sent');
    if (Platform.isMacOS) {
      expect(page.browser!.canGoBack, isFalse);
    } else {
      await go(page, 'back', '/e#end|1');
    }

    // The same for a form's result left before it finished loading.
    await (page as dynamic).controller.runJavaScript(
      "document.forms[0].action = '/unfinished'; document.forms[0].submit()",
    );
    await settle(() => served.contains('GET /never.png'), 'the result shows');
    await page.browser!.navigate('$origin/g');
    expect(page.browser!.canGoBack, isTrue);
    page = await reopen(page, '/g');
    if (Platform.isMacOS) {
      expect(page.browser!.canGoBack, isFalse);
    } else {
      await go(page, 'back', '/unfinished');
    }

    // A tab closed while it reopens loads nothing more, and its list stays.
    page = await reopen(page, '/unfinished');
    await page.browser!.navigate('$origin/h');
    await tester.pump(const Duration(seconds: 1));
    await Future<void>.delayed(const Duration(seconds: 1));
    page.dispose();
    page = await open();
    served.clear();
    final closing = page.browser!.navigate('http://$origin/h', restoring: true);
    // On Windows in the middle of the rebuild; the Mac is done at once.
    await Future<void>.delayed(
      Duration(milliseconds: Platform.isWindows ? 20 : 0),
    );
    page.dispose();
    await closing;
    await Future<void>.delayed(const Duration(seconds: 1));
    expect(served, isEmpty);
    page = await open();
    await page.browser!.navigate('http://$origin/h', restoring: true);
    await go(page, 'back', '/unfinished');

    // A list kept for another address is not used.
    page = await reopen(page, '/other');
    expect(page.browser!.canGoBack, isFalse);
    expect((await page.browser!.read())['title'], 'Page /other');
    page.dispose();
  });
}

/// A stand-in for the backend's proxy, which the Mac's local tabs load
/// through, on the Mac's network address: every tunnel reaches [port].
Future<Uri> _tunnel(int port) async {
  final proxy = await ServerSocket.bind(InternetAddress.anyIPv4, 0);
  addTearDown(proxy.close);
  proxy.listen((client) {
    final head = <int>[];
    late final StreamSubscription<List<int>> reading;
    reading = client.listen((data) async {
      head.addAll(data);
      final end = latin1.decode(head).indexOf('\r\n\r\n');
      if (end < 0) return;
      reading.pause();
      final upstream = await Socket.connect(InternetAddress.loopbackIPv4, port);
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      upstream.add(head.sublist(end + 4));
      upstream.listen(client.add, onDone: client.destroy, onError: (_) {});
      reading
        ..onData(upstream.add)
        ..onDone(upstream.destroy)
        ..resume();
    }, onError: (_) {});
  });
  final faces = await NetworkInterface.list(type: InternetAddressType.IPv4);
  final address = faces.expand((face) => face.addresses).first.address;
  return Uri.parse('http://$address:${proxy.port}');
}
