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

  testWidgets(
    'a local tab loads this computer\'s page by the link\'s own address',
    (tester) async {
      expect(Platform.isWindows, isTrue, reason: 'Run on Windows.');
      final data = await Directory.systemTemp.createTemp('relay-webview-test.');
      await registerWindowsWebView(data.path);

      // `/own` answers 403 to every Host but 127.0.0.1, as some local servers
      // do. The redirects cross between the two plain names, `/loop` forever.
      final served = <String>[];
      final preview = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() => preview.close(force: true));
      final port = preview.port;
      preview.listen((request) {
        final host = request.headers.value('host')!, path = request.uri.path;
        served.add('$host$path');
        final response = request.response;
        final other = host.startsWith('localhost') ? '127.0.0.1' : 'localhost';
        if (path == '/own' && host != '127.0.0.1:$port') {
          response.statusCode = HttpStatus.forbidden;
        } else if (path == '/cross' || path == '/loop') {
          response
            ..statusCode = HttpStatus.found
            ..headers.set(
              'location',
              'http://$other:$port${path == '/loop' ? path : '/own'}',
            );
        } else {
          response
            ..headers.contentType = ContentType.html
            ..write(
              '<title>PC page</title>'
              '<a id="other" href="http://$other:$port/linked">other</a>'
              '<a id="out" href="https://public.example/">out</a>',
            );
        }
        response.close();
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
      final controller = (local as dynamic).controller as WebViewController;
      Future<void> until(bool Function() done) async {
        for (var i = 0; i < 40 && !done(); i++) {
          await tester.pump(const Duration(milliseconds: 250));
        }
      }

      // Each address stays as it is; `relay.localhost` is how tabs saved by
      // older builds name their page.
      for (final address in [
        '127.0.0.1:$port/own?part=2&x=a%20b#form',
        'localhost:$port/a%20b?part=2#form',
        'relay.localhost:$port/saved',
      ]) {
        await local.browser!.navigate(address);
        expect(local.url, 'http://$address');
        expect(local.title, 'PC page');
        expect(served, contains(address.split(RegExp('[?#]')).first));
      }

      // A redirect or a link between the plain names stays in this tab.
      await local.browser!.navigate('localhost:$port/cross');
      expect(local.url, 'http://127.0.0.1:$port/own');
      await controller.runJavaScript(
        "document.getElementById('other').click()",
      );
      await until(() => local.url == 'http://localhost:$port/linked');
      expect(local.url, 'http://localhost:$port/linked');
      await expectLater(
        local.browser!.navigate('localhost:$port/loop'),
        throwsException,
      );
      expect(opened, isEmpty);

      // A normal tab refuses the same addresses.
      final normal = await open('normal', BrowserRoute.device);
      final before = served.length;
      for (final host in ['localhost', '127.0.0.1', 'relay.localhost']) {
        await expectLater(
          normal.browser!.navigate('$host:$port/refused'),
          throwsException,
        );
      }
      expect(served.skip(before), isNot(contains(endsWith('/refused'))));

      // The local page's public link opens in a new tab.
      await local.browser!.navigate('127.0.0.1:$port/own');
      await controller.runJavaScript("document.getElementById('out').click()");
      await until(() => opened.isNotEmpty);
      expect(opened, [
        'local https://public.example/ vpn=false local=true show=true',
      ]);
    },
  );
}
