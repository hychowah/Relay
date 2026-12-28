// Desktop check that text selected on a page stays selected when Relay's
// text field takes the keyboard, in a Browser tab and in an app's tab, so the
// question typed there is sent with it. Before, WebKit dropped the selection
// as the page gave up the keyboard: the highlight went, and an app's tab
// reported an empty selection (bug report of 2026-12-08). The app's tab runs
// Relay's own host page and bridge (public/), served here from RELAY_PUBLIC.
// On the Mac the selection is a real drag and the field gets a real click, as
// for page_keyboard_test.dart: run it from WSL with
// `npm run test:mac -- page_selection_test.dart` on a Mac that is awake,
// unlocked and left alone for about half a minute. On Windows run it from a
// copy of flutter/ and public/ on the Windows drive with
// `flutter test integration_test/page_selection_test.dart -d windows
// --dart-define=RELAY_PUBLIC=<that copy's public folder>`.
import 'dart:convert';
import 'dart:io';

import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/page_press.dart';
import 'package:relay_flutter/pages/page_surface.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/pages/web_page.dart';
import 'package:relay_flutter/window_capture.dart';
import 'package:relay_flutter/pages/windows_web_view.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_wkwebview/webview_flutter_wkwebview.dart';

const _public = String.fromEnvironment('RELAY_PUBLIC');
const _words = 'Hertzian stress';

// One line of large text, laid out alike in the Browser page and the app's.
const _text =
    '<p style="position:absolute;left:20px;top:30px;margin:0;'
    'font:28px/40px sans-serif;white-space:nowrap">$_words</p>';

void main() {
  final binding = IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('a selection on a page survives a click on Relay\'s field', (
    tester,
  ) async {
    expect(Platform.isMacOS || Platform.isWindows, isTrue);
    expect(_public, isNotEmpty, reason: 'Pass RELAY_PUBLIC; see above.');
    if (Platform.isMacOS) {
      binding.shouldPropagateDevicePointerEvents = true;
      addTearDown(() => binding.shouldPropagateDevicePointerEvents = false);
      listenForPagePresses();
    } else {
      // WebView2 holds this folder until the app ends: remove it afterwards.
      final data = await Directory.systemTemp.createTemp('relay-webview-test.');
      await registerWindowsWebView(data.path);
    }

    // Relay's origin serves its host page and bridge; the app's view is on
    // another origin, another port here, as an app's own server is.
    final requests = <String>[];
    late final String appPage;
    Future<void> serve(HttpRequest request) async {
      final response = request.response;
      final path = request.uri.path;
      requests.add('${request.requestedUri}');
      if (path == '/flutter-host.html' || path == '/app-bridge.js') {
        response.headers.contentType = path.endsWith('.js')
            ? ContentType('text', 'javascript', charset: 'utf-8')
            : ContentType.html;
        response.write(await File('$_public$path').readAsString());
      } else if (path == '/app') {
        response.headers.contentType = ContentType.html;
        response.write(appPage);
      } else {
        response.statusCode = 404;
      }
      await response.close();
    }

    final relayServer = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final appServer = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    // Dart's server forbids framing by another origin unless told otherwise.
    appServer.defaultResponseHeaders.removeAll('x-frame-options');
    addTearDown(() => relayServer.close(force: true));
    addTearDown(() => appServer.close(force: true));
    relayServer.listen(serve);
    appServer.listen(serve);
    final relay = Uri.parse('http://127.0.0.1:${relayServer.port}');
    final appOrigin = 'http://127.0.0.1:${appServer.port}';
    appPage =
        '<!doctype html><meta charset="utf-8"><body>$_text'
        '<script src="${relay.origin}/app-bridge.js"></script><script>'
        'RelayApp.connect({token: new URL(location.href).searchParams.get("token"),'
        ' parentOrigin: "${relay.origin}", getContext: () => ({viewId: "study"}),'
        ' present: async (intent) => intent});</script>';

    final browser = createWebPage(
      PageSpec(
        id: 'selection-browser',
        appId: WorkspaceApp.browserId,
        name: 'Browser',
        sessionId: 'selection-check',
        relayOrigin: relay,
      ),
      (_) {},
      records: RelayApi(relay),
    );
    addTearDown(browser.dispose);
    final app = createWebPage(
      PageSpec(
        id: 'selection-app',
        appId: 'study',
        name: 'Study',
        sessionId: 'selection-check',
        relayOrigin: relay,
        appView: {
          'url': '$appOrigin/app?token=selection-app',
          'origin': appOrigin,
        },
      ),
      (_) {},
    );
    addTearDown(app.dispose);

    final focus = FocusNode();
    addTearDown(focus.dispose);
    // Redraws the pages, so each native view follows its slot.
    final shown = ValueNotifier(0);
    addTearDown(shown.dispose);
    Widget slot(PageSurface page, String key) => Expanded(
      child: Padding(
        key: Key(key),
        padding: const EdgeInsets.all(8),
        child: ValueListenableBuilder(
          valueListenable: shown,
          builder: (_, _, _) =>
              Platform.isMacOS ? PageSlot(page: page) : page.widget,
        ),
      ),
    );
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Column(
            children: [
              Padding(
                padding: const EdgeInsets.all(12),
                child: TextField(focusNode: focus),
              ),
              Expanded(
                child: Row(
                  children: [slot(browser, 'browser'), slot(app, 'app')],
                ),
              ),
            ],
          ),
        ),
      ),
    );

    Future<void> settle([int ms = 400]) async {
      final until = DateTime.now().add(Duration(milliseconds: ms));
      while (DateTime.now().isBefore(until)) {
        await Future<void>.delayed(const Duration(milliseconds: 50));
        shown.value++;
        await tester.pump();
      }
    }

    Future<void> until(bool Function() done, String reason) async {
      final deadline = DateTime.now().add(const Duration(seconds: 20));
      while (!done()) {
        expect(DateTime.now().isBefore(deadline), isTrue, reason: reason);
        await settle(100);
      }
    }

    // Each native answer is waited for a while only, so a hang fails with
    // the step that hung.
    Future<T> answer<T>(Future<T> call, String step) => call.timeout(
      const Duration(seconds: 20),
      onTimeout: () => throw TestFailure('$step did not answer'),
    );

    var started = false;
    Future.wait([browser.ready, app.ready]).then((_) => started = true);
    await until(() => started, 'the pages did not start; served $requests');
    final controller = (browser as dynamic).controller as WebViewController;
    await answer(
      controller.loadHtmlString(
        '<!doctype html><title>Selection</title><body>$_text',
        baseUrl: 'https://example.com/',
      ),
      'loading the Browser page',
    );
    await until(() => browser.title == 'Selection', 'the page did not load');
    await settle(1000);

    // Where AppKit sends each press, for a failure to report.
    final routed = <String>[];
    const channel = MethodChannel('app.relay/browser');
    Future<void> mouse(String type, Offset at) async {
      final sent = await answer(
        channel.invokeMethod<Map>('mouse', {
          'type': type,
          'x': at.dx,
          'y': at.dy,
        }),
        'mouse $type',
      );
      if (type != 'dragged') routed.add('$type $sent');
      await Future<void>.delayed(const Duration(milliseconds: 60));
      shown.value++;
      await tester.pump();
    }

    Future<void> drag(Offset from, Offset to) async {
      if (Platform.isMacOS) {
        await mouse('down', from);
        for (var step = 1; step <= 8; step++) {
          await mouse('dragged', Offset.lerp(from, to, step / 8)!);
        }
        await mouse('up', to);
      } else {
        final gesture = await tester.startGesture(
          from,
          kind: PointerDeviceKind.mouse,
        );
        for (var step = 1; step <= 8; step++) {
          await Future<void>.delayed(const Duration(milliseconds: 40));
          await gesture.moveTo(Offset.lerp(from, to, step / 8)!);
        }
        await gesture.up();
      }
      await settle(600);
    }

    Future<void> click(Offset at) async {
      if (Platform.isMacOS) {
        await mouse('down', at);
        await mouse('up', at);
      } else {
        await tester.tapAt(at, kind: PointerDeviceKind.mouse);
      }
      await settle(600);
    }

    // What Workspace.send attaches: a Browser tab reads its page, an app's
    // tab asks the web view for its selection, then the message context.
    Future<Object?> sent(PageSurface page, String appId) async {
      final reading = page.browser;
      await answer(
        reading != null ? reading.read() : page.refreshSelection(),
        'reading the page for a message',
      );
      final fields = page.messageContext(appId, 'token')?.fields;
      return ((fields?['appContext'] as Map?)?['surface']
          as Map?)?['selection'];
    }

    // The selection the page still shows: on the Mac WebKit's own reading,
    // which also sees into the app's frame; on Windows the Browser page's
    // script; null for the app's frame there, which is on another origin.
    Future<String?> shownSelection(PageSurface page) async {
      final view = (page as dynamic).controller as WebViewController;
      if (Platform.isMacOS) {
        final id = (view.platform as WebKitWebViewController).webViewIdentifier;
        return await answer(
              channel.invokeMethod<String>('selection', id),
              'WebKit\'s selection',
            ) ??
            '';
      }
      if (page != browser) return null;
      return '${await answer(view.runJavaScriptReturningResult('getSelection().toString()'), 'the page\'s selection')}';
    }

    // The text's place on the page, for a drag from its first letter to its
    // last, as a person selects it.
    final box = jsonDecode(
      '${await answer(controller.runJavaScriptReturningResult('JSON.stringify(document.querySelector("p").getBoundingClientRect())'), 'measuring the text')}'
          .replaceAll(RegExp(r'^"|"$'), '')
          .replaceAll(r'\"', '"'),
    ) as Map;
    final line = (box['top'] as num) + (box['height'] as num) / 2;
    final first = Offset((box['left'] as num) + 1, line.toDouble());
    final last = Offset((box['right'] as num) - 1, line.toDouble());

    final field = tester.getCenter(find.byType(TextField));
    for (final (page, key, appId) in [
      (app, 'app', 'study'),
      (browser, 'browser', WorkspaceApp.browserId),
    ]) {
      final topLeft =
          tester.getTopLeft(find.byKey(Key(key))) + const Offset(8, 8);
      await drag(topLeft + first, topLeft + last);
      expect(
        page.context?['selection'],
        contains(_words),
        reason:
            '$key: Relay heard of no selection after the drag; the page '
            'shows "${await shownSelection(page)}"; $routed',
      );

      await click(field);
      expect(focus.hasFocus, isTrue, reason: '$key: $routed');
      expect(
        page.context?['selection'],
        contains(_words),
        reason: '$key: the page reported its selection gone; $routed',
      );
      final kept = await shownSelection(page);
      if (kept != null) {
        expect(
          kept,
          contains(_words),
          reason: '$key: the page lost its selection; $routed',
        );
      }
      expect(
        await sent(page, appId),
        contains(_words),
        reason: '$key: a message sent now would lack the selection; $routed',
      );
    }
  });
}
