import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/pages/page_script.dart';
import 'package:relay_flutter/pages/pages.dart';
import 'package:relay_flutter/pages/web_page.dart';
import 'package:relay_flutter/relay_records.dart';
import 'package:relay_flutter/workspace.dart';
import 'package:webview_flutter_platform_interface/webview_flutter_platform_interface.dart';

import 'support/fixture.dart';
import 'support/web_platform.dart';

void main() {
  const channel = MethodChannel('app.relay/browser');
  final binding = TestWidgetsFlutterBinding.ensureInitialized();
  late GlobalKey<ScaffoldMessengerState> messenger;
  late BrowserDownloads downloads;
  late HttpServer proxy;
  final direct = Completer<HttpResponse>();
  final requests = <HttpRequest>[];
  final published = <Map>[];
  final copies = <List<int>>[];

  setUp(() async {
    messenger = GlobalKey<ScaffoldMessengerState>();
    downloads = BrowserDownloads(messenger);
    requests.clear();
    published.clear();
    copies.clear();
    proxy = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    proxy.listen((request) async {
      requests.add(request);
      final response = request.response;
      switch (request.uri.path) {
        case '/file.pdf':
          direct.complete(response);
          return;
        case '/login':
          response.headers.contentType = ContentType.html;
          response.write('<p>Sign in</p>');
        case '/expired':
          response.headers.contentType = ContentType.json;
          response.write('{"error":"expired"}');
        case '/partial':
          response.contentLength = 50;
          final socket = await response.detachSocket();
          socket.add([1, 2, 3]);
          await socket.close();
          return;
        case '/refused':
          response.statusCode = 503;
        case '/moved':
          response.statusCode = 302;
          response.headers.set('Location', 'http://elsewhere.invalid/file');
        default:
          response.add([0, 1, 255]);
      }
      await response.close();
    });
    binding.defaultBinaryMessenger.setMockMethodCallHandler(channel, (
      call,
    ) async {
      expect(call.method, 'publishDownload');
      final args = call.arguments as Map;
      published.add(args);
      copies.add(await File(args['path'] as String).readAsBytes());
      return args['name'] == 'full.pdf' ? null : 'notes (1).pdf';
    });
  });

  tearDown(() async {
    await proxy.close(force: true);
    binding.defaultBinaryMessenger.setMockMethodCallHandler(channel, null);
    for (final entry in published) {
      expect(File(entry['path'] as String).existsSync(), isFalse);
    }
  });

  Future<void> save(
    WidgetTester tester,
    String url, {
    String name = 'notes.pdf',
    String? disposition,
    PageAsk? link,
  }) async {
    await tester.runAsync(
      () => HttpOverrides.runWithHttpOverrides(
        () => downloads.saveAndroid(
          {
            'url': url,
            'name': name,
            'disposition': ?disposition,
            'mime': 'application/pdf',
            'agent': 'Test browser',
            'cookie': 'session=fixture',
            'link': link != null,
          },
          BrowserRoute.vpn,
          Uri.parse('http://127.0.0.1:${proxy.port}'),
          link ?? _noAsk,
        ),
        _RealHttp(),
      ),
    );
    await tester.pumpAndSettle();
  }

  Future<void> showApp(WidgetTester tester) => tester.pumpWidget(
    MaterialApp(scaffoldMessengerKey: messenger, home: const Scaffold()),
  );

  testWidgets(
    'a VPN download keeps its session and reports the published name',
    (tester) async {
      await showApp(tester);
      await save(
        tester,
        'http://files.invalid/document',
        name: '../../notes.pdf',
      );
      final request = requests.single;
      expect(request.requestedUri.toString(), 'http://files.invalid/document');
      expect(request.headers.value('Cookie'), 'session=fixture');
      expect(request.headers.value('User-Agent'), 'Test browser');
      expect(published.single['name'], 'notes.pdf');
      expect(published.single['mime'], 'application/pdf');
      expect(copies.single, [0, 1, 255]);
      expect(find.text('Saved notes (1).pdf to Downloads'), findsOneWidget);
    },
  );

  test(
    'a direct download skips typed history and finishes after close',
    () async {
      final platform = TestWebPlatform();
      WebViewPlatform.instance = platform;
      final fixture = Fixture();
      final workspace = Workspace(
        api: fixture.w.api,
        deviceId: 'device',
        saveConversation: (_) async {},
        pages: (spec, changed) =>
            createWebPage(spec, changed, downloads: downloads),
      );
      addTearDown(workspace.dispose);
      await workspace.loadConfig();
      final opening = workspace.openApp(workspace.apps.first);
      await pumpEventQueue();
      final controller = platform.controller;
      controller.delegate.finished(controller.location);
      final tab = await opening;
      registerBrowserView(7, tab.page!);
      expect(tab.address, controller.location);

      const url = 'http://192.0.2.1/file.pdf';
      const event = MethodCall('download', {
        'view': 7,
        'url': url,
        'name': 'file.pdf',
      });
      final opened = workspace.openTyped(url);
      await controller.loaded.future;
      controller.delegate.started(url);

      // The page did not follow this link, so a frame did: the load goes on.
      final framed = browserChannelCall(
        const MethodCall('download', {
          'view': 7,
          'url': 'http://192.0.2.1/ad.pdf',
          'name': 'ad.pdf',
          'link': true,
        }),
      );
      await pumpEventQueue();
      final asked = RegExp(r'take\("(\d+)"')
          .firstMatch(controller.scripts.last)!;
      controller.channel.onMessageReceived(
        JavaScriptMessage(message: 'reply:{"id":"${asked[1]}","data":{}}'),
      );
      await framed;
      expect(tab.page!.browser!.loadProgress.value, isNotNull);

      await HttpOverrides.runWithHttpOverrides(() async {
        final transfer = browserChannelCall(event);
        final response = await direct.future;
        await opened;
        await pumpEventQueue();
        expect(workspace.error, isNull);
        expect(tab.address, controller.location);
        expect(tab.page!.browser!.loadProgress.value, isNull);
        expect(fixture.history, isEmpty);
        expect(requests.single.uri.toString(), '/file.pdf');
        expect(published, isEmpty);

        workspace.closeTab(tab);
        response.add([0, 1, 255]);
        await response.close();
        await transfer;
        expect(published.single['name'], 'file.pdf');
        expect(copies.single, [0, 1, 255]);

        await browserChannelCall(event);
        expect(requests, hasLength(1));
        expect(published, hasLength(1));
      }, _DirectHttp(proxy.port));
    },
  );

  testWidgets('attachment names take precedence over the Android guess', (
    tester,
  ) async {
    for (final (header, expected) in [
      (
        '''attachment; filename="Report.pdf"; filename*=UTF-8''Report.pdf''',
        'Report.pdf',
      ),
      (
        '''attachment; filename="plain.pdf"; filename*=UTF-8'en'..%2F%C3%A9%20a.pdf''',
        'é a.pdf',
      ),
      ('attachment; filename=a.pdf; size=3', 'a.pdf'),
      (
        '''attachment; filename="a;b.pdf"; filename*=UTF-8''bad%ZZ''',
        'a;b.pdf',
      ),
      ('attachment', 'download.pdf'),
    ]) {
      await save(
        tester,
        'http://files.invalid/download?id=5',
        name: 'download.pdf',
        disposition: header,
      );
      expect(published.last['name'], expected, reason: header);
    }
  });

  testWidgets("a page's download link names the file it starts", (
    tester,
  ) async {
    await showApp(tester);
    final asked = <String>[];
    await save(
      tester,
      'http://files.invalid/document',
      link: (script, _, _) async {
        asked.add(script('1'));
        return {'name': 'README.md'};
      },
    );
    expect(asked.single, contains('take("1","http://files.invalid/document")'));
    expect(requests.single.headers.value('Cookie'), 'session=fixture');
    expect(published.single['name'], 'README.md');
    expect(find.textContaining('Saved'), findsOneWidget);
  });

  testWidgets('a file the page made is read from it in pieces', (tester) async {
    await showApp(tester);
    final file = List.generate(1024 * 1024 + 3, (i) => i % 251);
    final read = RegExp(r'read\("1","f1",(\d+),(\d+)\)');
    await save(
      tester,
      'blob:https://chat.invalid/1',
      link: (script, _, _) async {
        final range = read.firstMatch(script('1'));
        if (range == null) {
          return {'name': 'README.md', 'file': 'f1', 'size': file.length};
        }
        final part = file.sublist(int.parse(range[1]!), int.parse(range[2]!));
        return {'base64': base64Encode(part)};
      },
    );
    expect(requests, isEmpty);
    expect(published.single['name'], 'README.md');
    expect(listEquals(copies.single, file), isTrue);
  });

  testWidgets('a page that loses its file publishes nothing', (tester) async {
    await showApp(tester);
    await save(
      tester,
      'blob:https://chat.invalid/1',
      link: (script, _, _) async => script('1').contains('take')
          ? {'name': 'README.md', 'file': 'f1', 'size': 3}
          : throw StateError('The page no longer has the file.'),
    );
    expect(published, isEmpty);
    expect(find.text("Couldn't download README.md"), findsOneWidget);
  });

  testWidgets("a download the page did not start saves nothing", (
    tester,
  ) async {
    await showApp(tester);
    await save(
      tester,
      'http://files.invalid/document',
      link: (_, _, _) async => {},
    );
    expect(requests, isEmpty);
    expect(published, isEmpty);
    expect(find.byType(SnackBar), findsNothing);
  });

  for (final (reason, url, path) in [
    ('private address', 'http://127.0.0.1/file', null),
    ('local file', 'file:///private', null),
    ('redirect', 'http://files.invalid/moved', '/moved'),
    ('VPN failure', 'http://files.invalid/refused', '/refused'),
    ('sign-in page', 'http://files.invalid/login', '/login'),
    ('JSON error', 'http://files.invalid/expired', '/expired'),
    ('partial response', 'http://files.invalid/partial', '/partial'),
  ]) {
    testWidgets('a $reason publishes nothing', (tester) async {
      await showApp(tester);
      final temp = Directory.systemTemp.createTempSync('downloads-test-');
      addTearDown(() => temp.deleteSync(recursive: true));
      await IOOverrides.runZoned(
        () => save(tester, url),
        getSystemTempDirectory: () => temp,
      );
      expect(find.text("Couldn't download notes.pdf"), findsOneWidget);
      expect(temp.listSync(), isEmpty);
      expect(requests.map((r) => r.uri.path), [?path]);
      expect(published, isEmpty);
    });
  }

  testWidgets('older phones skip the transfer', (tester) async {
    await showApp(tester);
    await downloads.saveAndroid(
      {'unsupported': true, 'url': 'http://files.invalid/document'},
      BrowserRoute.vpn,
      Uri.parse('http://127.0.0.1:${proxy.port}'),
      _noAsk,
    );
    await tester.pumpAndSettle();
    expect(find.text('Downloads need Android 10 or later.'), findsOneWidget);
    expect(requests, isEmpty);
    expect(published, isEmpty);
  });

  testWidgets('a failed write never reports a saved file', (tester) async {
    await showApp(tester);
    await save(tester, 'http://files.invalid/document', name: 'full.pdf');
    expect(published, hasLength(1));
    expect(find.text("Couldn't download full.pdf"), findsOneWidget);
  });
}

Future<Json> _noAsk(_, _, _) => throw StateError('No link to ask about.');

// The widget test binding's default client refuses loopback too.
class _RealHttp extends HttpOverrides {}

// Route the socket for a public test address to our local fixture only.
class _DirectHttp extends HttpOverrides {
  _DirectHttp(this.port);
  final int port;

  @override
  HttpClient createHttpClient(SecurityContext? context) =>
      super.createHttpClient(context)
        ..connectionFactory = (url, proxyHost, proxyPort) {
          expect(proxyHost, isNull);
          return Socket.startConnect(InternetAddress.loopbackIPv4, port);
        };
}
