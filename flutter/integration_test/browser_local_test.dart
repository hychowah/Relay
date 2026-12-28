// Mac check of local Browser tabs against real WKWebViews. A stand-in for
// the Relay backend's proxy answers as server/browser-proxy.ts does: a
// request for relay.localhost gets 407 without a login and the PC's page with
// the `local` login; another name passes without a login, as through the VPN.
// It needs no backend. Run it from WSL with
// `npm run test:mac -- browser_local_test.dart`.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:relay_flutter/pages/browser_route.dart';
import 'package:relay_flutter/pages/page_surface.dart';
import 'package:relay_flutter/pages/web_page.dart';
import 'package:webview_flutter/webview_flutter.dart';

const installedBundleId = 'app.relay.flutterExperiment';

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('a local tab reaches the PC page only with its own login', (
    tester,
  ) async {
    expect(Platform.isMacOS, isTrue, reason: 'Run on macOS.');
    expect(
      (await PackageInfo.fromPlatform()).packageName,
      isNot(installedBundleId),
      reason: "Run through npm run test:mac so the installed app's data stays untouched.",
    );
    // A port nothing on the Mac serves: only the stand-in answers it.
    final spare = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
    final port = spare.port;
    await spare.close();

    // The PC's pages, which the stand-in tunnels every request to.
    final served = <String>[];
    final pc = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => pc.close(force: true));
    pc.listen((request) {
      served.add(request.uri.path);
      request.response
        ..headers.contentType = ContentType.html
        ..write(
          request.uri.path == '/public'
              ? '<title>Public page</title>'
                    '<img src="http://relay.localhost:$port/from-vpn.png">'
              : '<title>PC page</title>'
                    '<a id="out" href="https://public.example/">out</a>',
        )
        ..close();
    });

    // The stand-in, on the Mac's network address: each CONNECT's host and
    // login, `-` for none.
    final seen = <String>[];
    addTearDown(() => debugPrint('Stand-in saw $seen; the PC served $served.'));
    final proxy = await ServerSocket.bind(InternetAddress.anyIPv4, 0);
    addTearDown(proxy.close);
    proxy.listen((client) {
      final head = <int>[];
      late StreamSubscription<List<int>> reading;
      reading = client.listen((data) async {
        head.addAll(data);
        final text = latin1.decode(head);
        final end = text.indexOf('\r\n\r\n');
        if (end < 0) return;
        reading.pause();
        final lines = text.substring(0, end).split('\r\n');
        final basic = RegExp(
          r'^proxy-authorization:\s*basic\s+(\S+)$',
          caseSensitive: false,
        );
        final login = lines
            .map((line) => basic.firstMatch(line)?.group(1))
            .nonNulls
            .map((value) => utf8.decode(base64.decode(value)).split(':').first)
            .firstOrNull;
        final host = lines.first.split(' ')[1].split(':').first;
        seen.add('$host ${login ?? '-'}');
        final status = !lines.first.startsWith('CONNECT ')
            ? '400 Bad Request'
            : host == 'relay.localhost' && login == null
            ? '407 Proxy Authentication Required\r\n'
                  'Proxy-Authenticate: Basic realm="Relay tabs"'
            : (host == 'relay.localhost') != (login == 'local')
            ? '403 Forbidden'
            : null;
        if (status != null) {
          client.write(
            'HTTP/1.1 $status\r\nContent-Length: 0\r\nConnection: close\r\n\r\n',
          );
          await client.flush();
          client.destroy();
          return;
        }
        final upstream = await Socket.connect(
          InternetAddress.loopbackIPv4,
          pc.port,
        );
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        final rest = head.sublist(
          latin1.encode(text.substring(0, end + 4)).length,
        );
        if (rest.isNotEmpty) upstream.add(rest);
        upstream.listen(client.add, onDone: client.destroy, onError: (_) {});
        reading.onData(upstream.add);
        reading.onDone(upstream.destroy);
        reading.resume();
      }, onError: (_) {});
    });
    final lan = [
      for (final face in await NetworkInterface.list(
        type: InternetAddressType.IPv4,
      ))
        for (final address in face.addresses)
          if (!address.isLoopback) address.address,
    ].first;

    final opened = <String>[];
    final pages = <PageSurface>[];
    Future<PageSurface> open(String id, BrowserRoute route) async {
      final page = createWebPage(
        PageSpec(
          id: id,
          appId: 'browser',
          name: 'Browser',
          sessionId: 'local-check',
          relayOrigin: Uri.parse('http://$lan:${proxy.port}'),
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

    WebViewController controller(PageSurface page) =>
        (page as dynamic).controller as WebViewController;

    // A typed localhost address goes through the stand-in by relay.localhost,
    // with the login once the 407 asks for it.
    final local = await open('local', BrowserRoute.local);
    await local.browser!.navigate('localhost:$port');
    expect(local.url, 'http://relay.localhost:$port/');
    expect(local.title, 'PC page');
    expect(
      seen,
      containsAllInOrder(['relay.localhost -', 'relay.localhost local']),
    );

    // A VPN tab open at the same time answers its page's relay.localhost
    // image with its own login, never the local tab's, so the stand-in
    // refuses it, and keeps WebRTC off.
    final vpn = await open('vpn', BrowserRoute.vpn);
    final before = seen.length;
    await vpn.browser!.navigate('http://public.test:$port/public');
    expect(vpn.title, 'Public page');
    expect(
      seen.skip(before),
      containsAllInOrder(['relay.localhost -', 'relay.localhost vpn']),
    );
    expect(seen.skip(before), isNot(contains('relay.localhost local')));
    expect(served, isNot(contains('/from-vpn.png')));
    final webrtc = await controller(
      vpn,
    ).runJavaScriptReturningResult("typeof RTCPeerConnection === 'function'");
    expect(['true', '1'], isNot(contains('$webrtc')));

    // The local page's public link opens in a new tab; the page stays.
    await controller(local)
        .runJavaScript("document.getElementById('out').click()");
    for (var i = 0; i < 20 && opened.isEmpty; i++) {
      await tester.pump(const Duration(milliseconds: 250));
    }
    expect(opened, [
      'local https://public.example/ vpn=false local=true show=true',
    ]);
    expect(local.url, 'http://relay.localhost:$port/');
  });
}
