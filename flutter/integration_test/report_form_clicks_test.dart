// Mac check that a real click reaches the page inside the Save report dialog
// (bug report of 2026-12-22). A web view gets no click wherever Flutter paints
// above it, and a dialog's outline, painted over the contents, counted as the
// whole dialog. A press on the form's button at its bottom right must also stay
// the form's, and not press Save only below it (bug report of 2026-12-29). The
// form is a synthetic page whose button only says that it was pressed, on
// Relay's own host page (public/), served here from RELAY_PUBLIC. Run it from
// WSL with `npm run test:mac -- report_form_clicks_test.dart` on a Mac that is
// awake, unlocked and left alone for about half a minute.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/bug_reports.dart';
import 'package:relay_flutter/pages/page_surface.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/report_form.dart';
import 'package:relay_flutter/report_start_notes.dart';
import 'package:relay_flutter/pages/web_page.dart';
import 'package:relay_flutter/workspace.dart';
import 'package:relay_flutter/workspace_style.dart';

const _public = String.fromEnvironment('RELAY_PUBLIC');

/// A row, a disclosure and a start button at fixed places. Its context lists
/// what was clicked.
const _form = '''<!doctype html><meta charset="utf-8">
<style>body{margin:0}button,summary{display:block;width:100%;height:50px}
#start{position:fixed;right:0;bottom:0;width:140px;height:40px}</style>
<button onclick="heard('row')">Workspace</button>
<details ontoggle="heard('more')"><summary>More workspaces</summary>More</details>
<button id="start" onclick="heard('start')">Save &amp; start</button>
<script>
const query = new URL(location.href).searchParams, clicked = [];
const send = type => parent.postMessage({version: 2, token: query.get('token'), type,
  context: {viewId: 'reportForm', state: {clicked}, generation: 0}}, query.get('parentOrigin'));
const heard = name => { clicked.push(name); send('relay.context'); };
send('relay.ready');
</script>''';

void main() {
  final binding = IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('a click reaches the form in the Save report dialog', (
    tester,
  ) async {
    expect(Platform.isMacOS, isTrue, reason: 'Run on macOS.');
    expect(_public, isNotEmpty, reason: 'Pass RELAY_PUBLIC; see above.');
    binding.shouldPropagateDevicePointerEvents = true;
    addTearDown(() => binding.shouldPropagateDevicePointerEvents = false);

    final relayServer = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final appServer = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    // Dart's server forbids framing by another origin unless told otherwise.
    appServer.defaultResponseHeaders.removeAll('x-frame-options');
    addTearDown(() => relayServer.close(force: true));
    addTearDown(() => appServer.close(force: true));
    final relay = Uri.parse('http://127.0.0.1:${relayServer.port}');
    final app = Uri.parse('http://127.0.0.1:${appServer.port}');
    relayServer.listen((request) async {
      final response = request.response;
      if (request.uri.path == '/flutter-host.html') {
        response.headers.contentType = ContentType.html;
        response.write(await File('$_public/flutter-host.html').readAsString());
      } else if (request.uri.path == '/api/apps/helper/view') {
        response.headers.contentType = ContentType.json;
        response.write(
          jsonEncode({
            'reportHandler': true,
            'origin': app.origin,
            'url':
                '${app.replace(path: '/form', queryParameters: {'token': request.uri.queryParameters['token'], 'parentOrigin': relay.origin})}',
          }),
        );
      } else {
        response.statusCode = 404;
      }
      await response.close();
    });
    appServer.listen((request) async {
      request.response.headers.contentType = ContentType.html;
      request.response.write(_form);
      await request.response.close();
    });

    PageSurface? page;
    Object? clicked() => (page?.context?['state'] as Map?)?['clicked'];
    final w = Workspace(
      api: RelayApi(relay),
      deviceId: 'clicks-check',
      pages: (spec, changed) => page = createWebPage(spec, changed),
      saveConversation: (_) async {},
    );
    addTearDown(w.dispose);
    w.apps = [
      WorkspaceApp.fromJson({
        'id': 'helper',
        'name': 'Helper',
        'reportHandler': true,
      }),
    ];

    Future<void> settle(int ms) async {
      final until = DateTime.now().add(Duration(milliseconds: ms));
      while (DateTime.now().isBefore(until)) {
        await Future<void>.delayed(const Duration(milliseconds: 50));
        await tester.pump();
      }
    }

    Future<void> show(Widget dialog) async {
      page = null;
      await tester.pumpWidget(
        MaterialApp(
          key: UniqueKey(),
          debugShowCheckedModeBanner: false,
          theme: workspaceTheme(Brightness.dark),
          home: Scaffold(body: dialog),
        ),
      );
      // The form loaded, and nothing in it was clicked yet.
      final deadline = DateTime.now().add(const Duration(seconds: 20));
      while (!'${clicked()}'.startsWith('[')) {
        expect(DateTime.now().isBefore(deadline), isTrue, reason: 'no form');
        await settle(100);
      }
      expect(clicked(), isEmpty);
      await settle(1000);
    }

    // Presses and releases the real mouse, and answers where AppKit sent it.
    Future<List<Object?>> click(Offset at) async {
      final sent = <Object?>[];
      for (final type in ['down', 'up']) {
        sent.add(
          await const MethodChannel(
            'app.relay/browser',
          ).invokeMethod<Map>('mouse', {'type': type, 'x': at.dx, 'y': at.dy}),
        );
        await settle(100);
      }
      await settle(500);
      return sent;
    }

    const row = Offset(100, 25), more = Offset(100, 75);

    await show(ReportDialog(workspace: w, save: (_, _) async => 'example'));
    final form = tester.getTopLeft(find.byType(ReportForm));
    final sent = [await click(form + row), await click(form + more)];
    debugPrint('Save report dialog: page heard ${clicked()}; $sent');
    expect(clicked(), ['row', 'more'], reason: '$sent');

    // Presses down the right side of the form's button and on to Save only, in
    // a dialog that fits and in one so low that its contents scroll under the
    // buttons: each press goes to the control drawn there.
    for (final height in [null, 560.0]) {
      var saves = 0;
      await show(
        Align(
          alignment: Alignment.topCenter,
          child: SizedBox(
            height: height,
            child: ReportDialog(
              workspace: w,
              save: (_, _) {
                saves++;
                return Completer<String>().future;
              },
            ),
          ),
        ),
      );
      final position = tester
          .state<ScrollableState>(
            find
                .descendant(
                  of: find.byType(SingleChildScrollView),
                  matching: find.byType(Scrollable),
                )
                .first,
          )
          .position;
      if (height != null) {
        // The form's button is now under Save only, scrolled out of view.
        expect(
          tester
              .getRect(find.byType(ReportForm))
              .contains(tester.getCenter(find.text('Save only'))),
          isTrue,
        );
        final hidden = await click(tester.getCenter(find.text('Save only')));
        debugPrint('Low dialog, not scrolled: $saves saves; $hidden');
        expect(saves, 1, reason: '$hidden');
        expect(clicked(), isEmpty, reason: '$hidden');
        continue;
      }
      position.jumpTo(position.maxScrollExtent);
      await settle(300);
      final box = tester.getRect(find.byType(ReportForm));
      final heard = <String>[];
      for (final up in [38.0, 20.0, 2.0]) {
        final sent = await click(box.bottomRight - Offset(30, up));
        heard.add('$up: ${clicked()}, $saves saves; $sent');
      }
      debugPrint('Form button: ${heard.join('\n')}');
      expect(clicked(), ['start', 'start', 'start'], reason: '$heard');
      expect(saves, 0, reason: '$heard');
      for (final down in [2.0, 8.0]) {
        await click(box.bottomRight + Offset(-30, down));
      }
      expect((clicked() as List).length, 3);
      expect(saves, 0, reason: 'the gap below the form');
      final below = await click(tester.getCenter(find.text('Save only')));
      debugPrint('Save only: $saves saves; $below');
      expect(saves, 1, reason: '$below');
    }

    // The cause: the same page in a dialog that keeps the theme's outline. If
    // this fails, Flutter lets the click through and ReportDialog needs no
    // outline of its own.
    await show(
      Dialog(
        child: ReportForm(
          workspace: w,
          notes: ReportStartNotes(w),
          appId: null,
          saved: false,
          save: () async => 'example',
          busy: (_) {},
          started: () {},
        ),
      ),
    );
    final outlined = await click(
      tester.getTopLeft(find.byType(ReportForm)) + row,
    );
    debugPrint('Outlined dialog: page heard ${clicked()}; $outlined');
    expect(clicked(), isEmpty, reason: '$outlined');
  });
}
