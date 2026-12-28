// Windows check of local Browser tabs against real WebView2s through
// lib/pages/windows_web_view.dart. A loopback fixture stands in for a preview this
// computer serves. Run it on Windows from a copy of flutter/ on the Windows
// drive with `flutter test integration_test/windows_local_test.dart -d
// windows`. It needs no Relay server, and its WebView2 data folder is
// temporary.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/pages/browser_route.dart';
import 'package:relay_flutter/pages/page_surface.dart';
import 'package:relay_flutter/pages/web_page.dart';
import 'package:relay_flutter/pages/windows_web_view.dart';
import 'package:webview_flutter/webview_flutter.dart';

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('a local tab loads this computer\'s page by relay.localhost', (
    tester,
  ) async {
    expect(Platform.isWindows, isTrue, reason: 'Run on Windows.');
    final data = await Directory.systemTemp.createTemp('relay-webview-test.');
    await registerWindowsWebView(data.path);

    final served = <String>[];
    final preview = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => preview.close(force: true));
    preview.listen((request) {
      served.add(request.uri.path);
      request.response
        ..headers.contentType = ContentType.html
        ..write(
          '<title>PC page</title>'
          '<a id="out" href="https://public.example/">out</a>',
        )
        ..close();
    });

    final opened = <String>[];
    final pages = <PageSurface>[];
    Future<PageSurface> open(String id, BrowserRoute route) async {
      final page = createWebPage(
        PageSpec(
          id: id,
          appId: 'browser',
          name: 'Browser',
          sessionId: 'local-check',
          relayOrigin: Uri.parse('http://127.0.0.1:9'),
          route: route,
        ),
        (_) {},
        openInNewTab: (
          opener,
          url, {
          required vpn,
          required local,
          required show,
          openedBy,
        }) => opened.add('$opener $url vpn=$vpn local=$local show=$show'),
      );
      pages.add(page);
      addTearDown(page.dispose);
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Row(
              children: [
                for (final page in pages) Expanded(child: page.widget),
              ],
            ),
          ),
        ),
      );
      await page.ready.timeout(const Duration(seconds: 20));
      return page;
    }

    final local = await open('local', BrowserRoute.local);
    await local.browser!.navigate('localhost:${preview.port}');
    expect(local.url, 'http://relay.localhost:${preview.port}/');
    expect(local.title, 'PC page');

    // A normal tab refuses the same address.
    final normal = await open('normal', BrowserRoute.device);
    await expectLater(
      normal.browser!.navigate('localhost:${preview.port}'),
      throwsException,
    );
    expect(served.where((path) => path == '/'), hasLength(1));

    // The local page's public link opens in a new tab.
    final controller = (local as dynamic).controller as WebViewController;
    await controller.runJavaScript("document.getElementById('out').click()");
    for (var i = 0; i < 40 && opened.isEmpty; i++) {
      await tester.pump(const Duration(milliseconds: 250));
    }
    expect(opened, [
      'local https://public.example/ vpn=false local=true show=true',
    ]);
  });
}
