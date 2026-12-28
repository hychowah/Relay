// Windows check of in-app tab memory readings against real WebView2s through
// lib/pages/web_page.dart and lib/pages/windows_web_view.dart. Covers empty reads, distinct
// normal tabs (light vs 200 MB heavy), a VPN tab in a second WebView2
// environment (other_environments_) in the same readMemory call, disposed tab
// omission, and per-reading latency. Run it on Windows from a copy of flutter/
// on the Windows drive with
// `flutter test integration_test/windows_tab_memory_test.dart -d windows`.
// It uses only loopback fixtures and temporary WebView2 data folders.
import 'dart:convert';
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
  final binding = IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('each tab reads its own renderer process memory, across '
      'normal and VPN environments', (tester) async {
    expect(Platform.isWindows, isTrue, reason: 'Run on Windows.');
    final data = await Directory.systemTemp.createTemp('relay-webview-test.');
    await registerWindowsWebView(data.path);

    // An empty read still reports Relay's own process memory without any views.
    final empty = await readMemory(const []);
    expect(empty.app, greaterThan(0));
    expect(empty.pages, isEmpty);

    // Local HTTP fixture for the heavy tab (BrowserRoute.local -> relay.localhost).
    final heavyServer = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => heavyServer.close(force: true));
    heavyServer.listen((request) async {
      request.response.headers.contentType = ContentType.html;
      request.response.write(
        '<!doctype html><title>Heavy</title><script>'
        'window.kept = new Uint8Array(200 << 20).fill(1);'
        "document.title = 'Heavy ready';</script>",
      );
      await request.response.close();
    });

    // A loopback stand-in proxy for a VPN tab in a second WebView2 environment.
    final proxy = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(proxy.close);
    proxy.listen((socket) {
      socket.first.then((bytes) {
        final line = latin1.decode(bytes).split('\r\n').first;
        final body = utf8.encode(
          '<!doctype html><title>VPN ready</title>VPN page',
        );
        socket.add([
          ...latin1.encode(
            line.startsWith('CONNECT')
                ? 'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n'
                : 'HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n'
                      'Content-Length: ${body.length}\r\n'
                      'Connection: close\r\n\r\n',
          ),
          ...body,
        ]);
        return socket.close();
      }, onError: (_) {});
    });

    PageSurface open(String id, BrowserRoute route) => createWebPage(
      PageSpec(
        id: id,
        appId: 'browser',
        name: 'Browser',
        sessionId: 'memory-check',
        relayOrigin: Uri.parse('http://127.0.0.1:${proxy.port}'),
        route: route,
      ),
      (_) {},
    );

    final light = open('light', BrowserRoute.device);
    final heavy = open('heavy', BrowserRoute.local);
    final vpn = open('vpn', BrowserRoute.vpn);
    var heavyDisposed = false;
    addTearDown(() {
      light.dispose();
      if (!heavyDisposed) heavy.dispose();
      vpn.dispose();
    });

    Future<void> pumpPages(List<PageSurface> pages) => tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Column(
            children: [for (final page in pages) Expanded(child: page.widget)],
          ),
        ),
      ),
    );
    await pumpPages([light, heavy, vpn]);
    await light.ready.timeout(const Duration(seconds: 20));
    await heavy.ready.timeout(const Duration(seconds: 20));
    await vpn.ready.timeout(const Duration(seconds: 20));

    WebViewController controller(PageSurface page) =>
        (page as dynamic).controller as WebViewController;

    Future<void> until(
      Future<bool> Function() done,
      String Function() reason,
    ) async {
      final deadline = DateTime.now().add(const Duration(seconds: 20));
      while (!await done()) {
        expect(DateTime.now().isBefore(deadline), isTrue, reason: reason());
        await Future<void>.delayed(const Duration(milliseconds: 100));
        await tester.pump();
      }
    }

    await controller(light)
        .loadHtmlString('<!doctype html><title>Light ready</title>Light page');
    await heavy.browser!.navigate('localhost:${heavyServer.port}');
    await vpn.browser!.navigate('http://vpn-memory.test/');

    await until(
      () async =>
          light.title == 'Light ready' &&
          heavy.title == 'Heavy ready' &&
          vpn.title == 'VPN ready',
      () =>
          'All three pages must finish loading '
          '(got light=${light.title}, heavy=${heavy.title}, vpn=${vpn.title}).',
    );

    // Wait briefly for WebView2's process snapshot to reflect the committed
    // frames and memory.
    var reading = await readMemory([light, heavy, vpn]);
    await until(
      () async {
        reading = await readMemory([light, heavy, vpn]);
        return reading.pages.containsKey(light) &&
            reading.pages.containsKey(heavy) &&
            reading.pages.containsKey(vpn);
      },
      () =>
          'All three tabs must report renderer process memory '
          '(got ${reading.pages.length}/3).',
    );

    final lightUse = reading.pages[light]!;
    final heavyUse = reading.pages[heavy]!;
    final vpnUse = reading.pages[vpn]!;
    expect(reading.app, greaterThan(0));
    expect(lightUse.bytes, greaterThan(0));
    expect(vpnUse.bytes, greaterThan(0));
    expect(
      {lightUse.process, heavyUse.process, vpnUse.process}.length,
      3,
      reason:
          'Distinct origins and separate VPN environment must map to distinct '
          'renderer PIDs without FrameId collisions.',
    );
    expect(
      heavyUse.bytes - lightUse.bytes,
      greaterThan(150 << 20),
      reason: 'The heavy tab must reflect its 200 MB allocation.',
    );

    // Measure the cost of a batched reading across both environments.
    const reads = 50;
    final watch = Stopwatch()..start();
    for (var i = 0; i < reads; i++) {
      await readMemory([light, heavy, vpn]);
    }
    final micros = watch.elapsedMicroseconds / reads;
    binding.reportData = {
      'readingMicroseconds': micros,
      'lightMb': lightUse.bytes >> 20,
      'heavyMb': heavyUse.bytes >> 20,
      'vpnMb': vpnUse.bytes >> 20,
      'appMb': reading.app >> 20,
    };
    // ignore: avoid_print
    print(
      'WINDOWS TAB MEMORY one reading of 3 tabs (2 envs): '
      '${micros.round()} µs; light ${lightUse.bytes >> 20} MB '
      '(pid ${lightUse.process}), heavy ${heavyUse.bytes >> 20} MB '
      '(pid ${heavyUse.process}), vpn ${vpnUse.bytes >> 20} MB '
      '(pid ${vpnUse.process}), app ${reading.app >> 20} MB',
    );
    expect(micros, lessThan(50000), reason: 'A reading must stay cheap.');

    // Disposing a tab omits it cleanly without affecting the remaining tabs.
    heavyDisposed = true;
    heavy.dispose();
    await pumpPages([light, vpn]);
    await tester.pump(const Duration(milliseconds: 200));
    final afterDispose = await readMemory([light, heavy, vpn]);
    expect(afterDispose.pages.containsKey(heavy), isFalse);
    expect(afterDispose.pages.containsKey(light), isTrue);
    expect(afterDispose.pages.containsKey(vpn), isTrue);

    await tester.pumpWidget(const SizedBox());
    for (final path in [data.path, '${data.path} VPN']) {
      try {
        await Directory(path).delete(recursive: true);
      } on FileSystemException {
        // WebView2 may hold its files until the test app exits.
      }
    }
  });
}
