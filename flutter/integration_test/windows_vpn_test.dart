// Windows check of Browser VPN tabs against real WebView2s through
// lib/pages/windows_web_view.dart. A loopback fixture stands in for the Relay
// backend's proxy and records what reaches it; a second fixture records any
// request that went direct. Run it on Windows from a copy of flutter/ on the
// Windows drive with `flutter test integration_test/windows_vpn_test.dart -d
// windows`. It needs no Relay server, no NordVPN and none of the app's
// settings, records or sign-ins: its WebView2 data folders are temporary.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/gestures.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/pages/browser_route.dart';
import 'package:relay_flutter/pages/page_surface.dart';
import 'package:relay_flutter/pages/web_page.dart';
import 'package:relay_flutter/pages/windows_web_view.dart';
import 'package:webview_flutter/webview_flutter.dart';

// A 1-pixel PNG.
final _png = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
);

// Whether WebRTC is there, in the page or, as a page could take it, in a
// fresh frame. With a STUN server, WebView2's WebRTC finds Windows' own
// address even when told to keep to the proxy.
const _webRtc = '''String((() => {
  const frame = document.createElement('iframe');
  document.documentElement.appendChild(frame);
  return [window, frame.contentWindow].some(
    (w) => typeof (w.RTCPeerConnection || w.webkitRTCPeerConnection) === 'function');
})())''';

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('a VPN tab and the tabs it opens load only through its proxy', (
    tester,
  ) async {
    expect(Platform.isWindows, isTrue, reason: 'Run on Windows.');
    final data = await Directory.systemTemp.createTemp('relay-webview-test.');
    await registerWindowsWebView(data.path);

    final direct = <String>[];
    final site = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => site.close(force: true));
    site.listen((request) {
      direct.add('${request.method} ${request.uri}');
      request.response
        ..statusCode = 404
        ..close();
    });

    // The proxy answers plain http in absolute form and refuses tunnels.
    final asked = <String>[];
    final proxy = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
    proxy.listen((socket) {
      socket.first.then((bytes) {
        final line = latin1.decode(bytes).split('\r\n').first;
        asked.add(line);
        final target = line.split(' ')[1];
        final (status, type, body) = switch (target) {
          'http://vpn-site.test/' => (
            '200 OK',
            'text/html',
            utf8.encode('''<!doctype html><title>VPN site</title>
              <link rel="icon" href="/icon.png">
              <img src="http://127.0.0.1:${site.port}/image.png">VPN SITE'''),
          ),
          'http://vpn-site.test/icon.png' => ('200 OK', 'image/png', _png),
          // A link that covers the page, so a click anywhere opens it.
          'http://vpn-site.test/opener' => (
            '200 OK',
            'text/html',
            utf8.encode('''<!doctype html><body style="margin:0">
              <a href="/opened" target="_blank"
                style="position:fixed;inset:0">New tab</a>'''),
          ),
          'http://vpn-site.test/opened' => (
            '200 OK',
            'text/html',
            utf8.encode('<!doctype html><title>Opened</title>OPENED'),
          ),
          // The backend's refusal of plain http, as with NordVPN down.
          'http://vpn-site.test/refused' => (
            '503 Service Unavailable',
            'text/plain',
            <int>[],
          ),
          _ => ('404 Not Found', 'text/plain', <int>[]),
        };
        socket.add([
          ...latin1.encode(
            line.startsWith('CONNECT')
                ? 'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n'
                : 'HTTP/1.1 $status\r\nContent-Type: $type\r\n'
                      'Content-Length: ${body.length}\r\nConnection: close\r\n\r\n',
          ),
          ...body,
        ]);
        return socket.close();
      }, onError: (_) {});
    });
    var proxyOpen = true;
    addTearDown(() async {
      if (proxyOpen) await proxy.close();
    });

    PageSpec spec(String id, {required bool vpn, int? port}) => PageSpec(
      id: id,
      appId: 'browser',
      name: 'Browser',
      sessionId: 'vpn-check',
      relayOrigin: Uri.parse('http://127.0.0.1:${port ?? proxy.port}'),
      route: vpn ? BrowserRoute.vpn : BrowserRoute.device,
    );

    // Each new tab a page asks for, with the route BrowserRoute.of gives it.
    final newTabs = <(String, BrowserRoute)>[];
    final pages = <PageSurface>[];
    Future<PageSurface> open(String id, {required bool vpn}) async {
      final page = createWebPage(
        spec(id, vpn: vpn),
        (_) {},
        openInNewTab:
            (_, url, {required vpn, required local, required show, openedBy}) =>
                newTabs.add((
                  url,
                  BrowserRoute.of(Uri.parse(url), vpn: vpn, local: local),
                )),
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

    Future<void> until(bool Function() done, String what) async {
      for (var i = 0; i < 40 && !done(); i++) {
        await tester.pump(const Duration(milliseconds: 250));
      }
      expect(done(), isTrue, reason: what);
    }

    Future<bool> webRtc(PageSurface page) async {
      final controller = (page as dynamic).controller as WebViewController;
      return '${await controller.runJavaScriptReturningResult(_webRtc)}'
          .contains('true');
    }

    final vpn = await open('vpn', vpn: true);
    await vpn.browser!.navigate('http://vpn-site.test/');
    expect(
      (await vpn.browser!.read())['text'],
      contains('VPN SITE'),
      reason: 'The VPN page did not come through its proxy.',
    );
    // The page's loopback image and its site icon go to the proxy too.
    await until(
      () => asked.contains('GET http://vpn-site.test/icon.png HTTP/1.1'),
      'The site icon was not fetched through the proxy.',
    );
    await until(() => vpn.browser!.icon != null, 'The site icon is missing.');
    expect(direct, isEmpty, reason: 'A VPN page reached a site directly.');

    // A link the VPN page opens in a new tab gets a VPN tab, whose page also
    // comes through the proxy.
    await vpn.browser!.navigate('http://vpn-site.test/opener');
    await tester.tap(find.byType(WebViewWidget), kind: PointerDeviceKind.mouse);
    await until(() => newTabs.isNotEmpty, 'The new-tab link opened no tab.');
    expect(newTabs, [('http://vpn-site.test/opened', BrowserRoute.vpn)]);
    final opened = await open('opened', vpn: true);
    await opened.browser!.navigate(newTabs.single.$1);
    expect(
      (await opened.browser!.read())['text'],
      contains('OPENED'),
      reason: 'The new VPN tab did not come through the proxy.',
    );
    expect(direct, isEmpty, reason: 'A new VPN tab reached a site directly.');

    // WebRTC, whose UDP would leave over Windows' own network, is off in VPN
    // tabs and on in normal ones.
    final normal = await open('normal', vpn: false);
    expect(await webRtc(normal), isTrue, reason: 'A normal tab lost WebRTC.');
    expect(await webRtc(vpn), isFalse, reason: 'The VPN tab has WebRTC.');

    // A plain http page the proxy refuses, and with the proxy gone a public
    // site, do not load and say the VPN route failed.
    // From the load's own error, not from navigate's 30 s timeout.
    final vpnFailed = throwsA(
      predicate(
        (Object e) =>
            '$e'.contains('did not load through the VPN') &&
            !'$e'.contains('no answer in 30 s'),
      ),
    );
    await expectLater(
      vpn.browser!.navigate('http://vpn-site.test/refused'),
      vpnFailed,
    );
    await proxy.close();
    proxyOpen = false;
    await expectLater(vpn.browser!.navigate('http://example.com/'), vpnFailed);

    // VPN tabs share one WebView2 browser, which WebView2 will not start again
    // with another proxy: a tab naming one loads nothing. The check runs in a
    // zone of its own, which keeps the web view's own later reports of that
    // refusal; errors do not cross zones, so it awaits there too.
    final checked = Completer<void>();
    runZonedGuarded(
      () async {
        final other = createWebPage(
          spec('other', vpn: true, port: site.port),
          (_) {},
        );
        await expectLater(other.ready, throwsA(anything));
        await expectLater(
          other.browser!.navigate('http://vpn-site.test/'),
          throwsA(anything),
        );
        await expectLater(
          other.browser!.browserAction('reload'),
          throwsA(anything),
        );
        other.dispose();
        checked.complete();
      },
      (error, stack) {
        if (error is TestFailure && !checked.isCompleted) {
          checked.completeError(error, stack);
        }
      },
    );
    await checked.future.timeout(const Duration(seconds: 60));
    expect(direct, isEmpty, reason: 'A VPN page reached a site directly.');
  });
}
