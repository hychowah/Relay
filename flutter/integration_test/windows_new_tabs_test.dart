// Windows check of links a person opens in a new tab, against a real WebView2
// through lib/pages/windows_web_view.dart. Run it on Windows from a copy of
// flutter/ on the Windows drive with
// `flutter test integration_test/windows_new_tabs_test.dart -d windows`.
// It uses only a loopback fixture server and a temporary WebView2 data folder.
// Ctrl-click and the link menu need a person: WebView2 reads the real keys.
import 'dart:io';

import 'package:flutter/gestures.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/pages/windows_web_view.dart';
import 'package:webview_flutter/webview_flutter.dart';

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('a clicked new-tab link opens a tab; a sized window does not', (
    tester,
  ) async {
    expect(Platform.isWindows, isTrue, reason: 'Run on Windows.');
    final data = await Directory.systemTemp.createTemp('relay-webview-test.');
    await registerWindowsWebView(data.path);

    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    var selfLoads = 0;
    server.listen((request) async {
      await request.drain<void>();
      if (request.uri.path == '/self-opener') selfLoads++;
      if (request.uri.path == '/redirect') {
        request.response
          ..statusCode = HttpStatus.found
          ..headers.set('location', '/target');
        await request.response.close();
        return;
      }
      request.response.headers.contentType = ContentType.html;
      // One link or block covers the page, so a click anywhere opens it.
      request.response.write(switch (request.uri.path) {
        '/plain-opener' => _cover('<a href="/plain" $_fill>Plain</a>'),
        '/self-opener' => _cover('<a href="/self-opener" $_fill>Self</a>'),
        '/fragment-opener' => _cover('<a href="#part" $_fill>Part</a>'),
        '/get-opener' => _cover(
          '<form action="/get"><button $_fill>Get</button></form>',
        ),
        '/post-opener' => _cover(
          '<form method="post" action="/post"><input name="q" value="1">'
          '<button $_fill>Post</button></form>',
        ),
        '/script-opener' => _cover(
          '<div onclick="location.href=\'/script\'" $_fill>Script</div>',
        ),
        '/redirect-opener' => _cover('<a href="/redirect" $_fill>Go</a>'),
        '/opener' =>
          '''<!doctype html><body style="margin:0">
            <a href="/link" target="_blank" style="position:fixed;inset:0">
            New tab</a>''',
        '/sized-opener' =>
          '''<!doctype html><body style="margin:0">
            <div style="position:fixed;inset:0"
              onclick="window.open('/sized', '', 'width=400,height=400')">Sized</div>''',
        _ => '<title>${request.uri.path}</title>',
      });
      await request.response.close();
    });
    final origin = 'http://127.0.0.1:${server.port}';

    final tabs = <String>[];
    var url = '';
    final controller = WebViewController();
    await controller.setJavaScriptMode(JavaScriptMode.unrestricted);
    await controller.setNavigationDelegate(
      NavigationDelegate(onUrlChange: (change) => url = change.url ?? ''),
    );
    await watchWindowsNewTabs(
      controller.platform,
      (url, {required show, required link}) =>
          tabs.add('$url ${show ? 'shown' : 'behind'}${link ? ' link' : ''}'),
    );
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(body: WebViewWidget(controller: controller)),
      ),
    );

    Future<void> until(bool Function() done, String reason) async {
      final end = DateTime.now().add(const Duration(seconds: 10));
      while (!done()) {
        expect(DateTime.now().isBefore(end), isTrue, reason: reason);
        await Future<void>.delayed(const Duration(milliseconds: 100));
        await tester.pump();
      }
    }

    Future<void> open(String path) async {
      await controller.loadRequest(Uri.parse('$origin$path'));
      await until(() => url == '$origin$path', '$path did not load');
      await Future<void>.delayed(const Duration(seconds: 1));
      tabs.clear();
    }

    final page = find.byType(WebViewWidget);
    for (final (buttons, expected) in [
      (kPrimaryButton, 'shown'),
      (kTertiaryButton, 'behind'),
    ]) {
      await open('/opener');
      await tester.tap(page, kind: PointerDeviceKind.mouse, buttons: buttons);
      await until(() => tabs.isNotEmpty, 'button $buttons opened no tab');
      expect(tabs, ['$origin/link $expected']);
      expect(url, '$origin/opener', reason: 'the opener must stay');
    }

    // A sized window keeps the package's policy: it loads in the same view.
    await open('/sized-opener');
    await tester.tap(page, kind: PointerDeviceKind.mouse);
    await until(
      () => url == '$origin/sized',
      'a sized window must load in the same view (address: $url, tabs: $tabs)',
    );
    expect(tabs, isEmpty);

    // Address switching: a plain click on a link that leaves the page opens a
    // shown tab and the page stays; forms, scripts, a #fragment jump and a
    // redirect stay in the page; off, the link loads in the page.
    await setWindowsLinksOpenTabs(true);
    await open('/plain-opener');
    await tester.tap(page, kind: PointerDeviceKind.mouse);
    await until(() => tabs.isNotEmpty, 'a plain link opened no tab');
    expect(tabs, ['$origin/plain shown link']);
    expect(url, '$origin/plain-opener', reason: 'the page must stay');
    for (final (opener, lands) in [
      ('/fragment-opener', '/fragment-opener#part'),
      ('/get-opener', '/get?'),
      ('/post-opener', '/post'),
      ('/script-opener', '/script'),
    ]) {
      await open(opener);
      await tester.tap(page, kind: PointerDeviceKind.mouse);
      await until(
        () => url == '$origin$lands',
        '$opener must stay in the page (address: $url, tabs: $tabs)',
      );
      expect(tabs, isEmpty, reason: opener);
    }
    // A link to the page's own address reloads it in place.
    await open('/self-opener');
    final loads = selfLoads;
    await tester.tap(page, kind: PointerDeviceKind.mouse);
    await until(() => selfLoads > loads, 'a link to this page must reload it');
    expect(tabs, isEmpty);
    // The link's own load opens a tab; the redirect it would follow never
    // starts in the page.
    await open('/redirect-opener');
    await tester.tap(page, kind: PointerDeviceKind.mouse);
    await until(() => tabs.isNotEmpty, 'a redirecting link opened no tab');
    expect(tabs, ['$origin/redirect shown link']);
    await setWindowsLinksOpenTabs(false);
    await open('/plain-opener');
    await tester.tap(page, kind: PointerDeviceKind.mouse);
    await until(() => url == '$origin/plain', 'off, the link must load here');
    expect(tabs, isEmpty);

    await tester.pumpWidget(const SizedBox());
    try {
      await data.delete(recursive: true);
    } on FileSystemException {
      // WebView2 may hold its files until the test app exits.
    }
  });
}

const _fill = 'style="position:fixed;inset:0;display:block;width:100%"';
String _cover(String body) => '<!doctype html><body style="margin:0">$body';
