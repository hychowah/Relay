import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/bug_reports.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/split_layout.dart';
import 'package:relay_flutter/workspace.dart';
import 'package:relay_flutter/workspace_style.dart';

import 'support/fake_page.dart';
import 'support/fixture.dart';

class _Form extends FakePage {
  _Form(super.spec, super.changed);
  Json state = {};
  @override
  Json get context => {'viewId': 'reportForm', 'state': state};
  final sent = <Json>[];
  @override
  Future<void> sendReport(Json data) async {
    sent.add(data);
  }

  void emit(Json value) {
    state = value;
    changed(true);
  }
}

void main() {
  test('focus follows a split, including an app replacing a blank with the same tab id, and freezes at Stop', () async {
    final w = Fixture().w;
    addTearDown(w.dispose);
    await w.start();
    final browser = await w.openApp(w.apps.first);
    w.recorder.start();
    w.recorder.focus(browser.appId, browser.id, phase: 'start');
    w.newTab();
    final room = await w.openApp(w.apps[1]);
    w.dropInSplit(browser, room, SplitSide.left);
    w.select(room);
    w.pageShown = false;
    expect(w.focusedPage, isNull);
    w.pageShown = true;
    w.changed();
    w.recorder.stopPressed(appId: w.active?.appId, tabId: w.active?.id);
    w.select(browser);
    w.recorder.stop();
    expect(w.recorder.report['stoppedAppId'], 'room-layout');
    expect(
      w.recorder.events
          .where((e) => e['type'] == 'focus')
          .map((e) => e['appId']),
      [
        'browser',
        null,
        'room-layout',
        'browser',
        'room-layout',
        null,
        'room-layout',
        'room-layout',
      ],
    );
  });
  // On the Mac a click never reaches a page under anything Flutter paints, and
  // a drawing counts by its whole rectangle, so an outline takes every click
  // inside it.
  testWidgets('the dialog paints its outline under the form, not over it', (
    tester,
  ) async {
    final api = RelayApi(
      Uri.parse('https://relay.test'),
      client: MockClient(
        (_) async => http.Response(
          jsonEncode({
            'reportHandler': true,
            'url': 'https://app.test/_relay/view?token=x',
          }),
          200,
        ),
      ),
    );
    final w = Workspace(
      api: api,
      deviceId: 'test',
      pages: _Form.new,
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
    final theme = workspaceTheme(Brightness.dark);
    await tester.pumpWidget(
      MaterialApp(
        debugShowCheckedModeBanner: false,
        theme: theme,
        home: Scaffold(
          body: ReportDialog(workspace: w, save: (_, _) async => 'example'),
        ),
      ),
    );
    await tester.pumpAndSettle();
    final over = TestRecordingCanvas();
    RenderObject? box = tester.renderObject(find.text('View Helper'));
    for (; box != null; box = box.parent) {
      if (box is RenderCustomPaint) {
        box.foregroundPainter?.paint(over, box.size);
      }
      if (box is RenderDecoratedBox) {
        expect(box.position, DecorationPosition.background);
      }
    }
    expect(over.invocations, isEmpty);
    final line = (theme.dialogTheme.shape! as OutlinedBorder).side.color;
    expect(find.byType(Dialog), paints..drrect(color: line));
  });
  // On Android two native pages at once leave a hole in a dialog between them.
  testWidgets(
    'on Android the page under the dialog is not drawn, and stays loaded',
    (tester) async {
      final f = Fixture();
      await f.w.start();
      final tab = await f.w.openApp(f.w.apps[1]);
      final page = tab.page as FakePage;
      tester.view.physicalSize = const Size(1200, 800);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        RelayApp(workspace: f.w, saveDraft: (_) async {}),
      );
      await tester.pumpAndSettle();
      final shown = find.text('View Room layout');
      final kept = find.text('View Room layout', skipOffstage: false);
      final element = shown.evaluate().single;
      await tester.tap(find.byTooltip('Report a bug you just saw'));
      // The window picture is made by the engine, outside the test's clock.
      for (
        var i = 0;
        i < 100 && find.text('Save report').evaluate().isEmpty;
        i++
      ) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 10)),
        );
        await tester.pump(const Duration(milliseconds: 20));
      }
      await tester.pumpAndSettle();
      expect(find.text('Save report'), findsOneWidget);
      expect(
        shown,
        defaultTargetPlatform == TargetPlatform.android
            ? findsNothing
            : findsOneWidget,
      );
      expect(kept.evaluate().single, same(element));
      await tester.tap(find.text('Discard'));
      await tester.pump();
      if (defaultTargetPlatform == TargetPlatform.android) {
        expect(find.text('Save report'), findsNothing, reason: 'no fade out');
      }
      await tester.pumpAndSettle();
      expect(shown.evaluate().single, same(element));
      expect(page.disposed, isFalse);
      await tester.pumpWidget(const SizedBox());
    },
    variant: const TargetPlatformVariant({
      TargetPlatform.android,
      TargetPlatform.macOS,
      TargetPlatform.windows,
    }),
  );
  testWidgets(
    'the form receives only saved evidence, records failed and successful attempts, and saves once',
    (tester) async {
      late _Form form;
      final attempts = <Json>[];
      const pixel =
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
      final api = RelayApi(
        Uri.parse('https://relay.test'),
        client: MockClient((request) async {
          if (request.url.path.endsWith('/view')) {
            return http.Response(
              jsonEncode({
                'reportHandler': true,
                'url': 'https://app.test/_relay/view?token=x',
              }),
              200,
            );
          }
          if (request.method == 'PATCH') {
            attempts.add(jsonDecode(request.body)['attempt'] as Json);
            return http.Response('{}', 200);
          }
          if (request.url.path.endsWith('/screenshot')) {
            return http.Response.bytes(base64Decode(pixel), 200);
          }
          if (request.url.path == '/api/bug-reports') {
            return http.Response(
              jsonEncode([
                {
                  'id': 'example',
                  'description': 'Desk missing',
                  'events': 1,
                  'screenshot': true,
                },
              ]),
              200,
            );
          }
          return http.Response(
            jsonEncode({
              'id': 'example',
              'stoppedAppId': 'room-layout',
              'description': 'Desk missing',
              'category': 'bug',
              'attempts': attempts,
              'screenshot': 'test.png',
              'events': [
                {
                  'type': 'request',
                  'path': '/api/bug-reports/other',
                  'reply': 'private',
                },
              ],
            }),
            200,
          );
        }),
      );
      final w = Workspace(
        api: api,
        deviceId: 'test',
        pages: (spec, changed) => form = _Form(spec, changed),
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
      final saves = <(String, String)>[];
      await tester.pumpWidget(
        MaterialApp(
          theme: workspaceTheme(Brightness.light),
          home: Scaffold(
            body: Builder(
              builder: (context) => TextButton(
                onPressed: () => showDialog<bool>(
                  context: context,
                  builder: (_) => ReportDialog(
                    workspace: w,
                    save: (kind, text) async {
                      saves.add((kind, text));
                      return 'example';
                    },
                  ),
                ),
                child: const Text('Test'),
              ),
            ),
          ),
        ),
      );
      await tester.tap(find.text('Test'));
      await tester.pumpAndSettle();
      expect(form.sent.single, {'appId': null, 'saved': false});
      expect(saves, isEmpty);
      final original = form;
      await tester.enterText(find.byType(TextField), 'Desk missing');
      await tester.tap(find.text('Request'));
      await tester.pumpAndSettle();
      expect(find.text('What would you like to change?'), findsOneWidget);
      expect(find.text('Screenshot'), findsNothing);
      await tester.tap(find.text('0 events'));
      await tester.pumpAndSettle();
      expect(find.textContaining('private information'), findsOneWidget);
      expect(find.textContaining('screenshot of this window'), findsNothing);
      await tester.tap(find.text('Bug'));
      await tester.pumpAndSettle();
      expect(form, same(original));
      expect(form.sent, hasLength(1));
      expect(saves, isEmpty);
      form.emit({'requestId': 'a'});
      await tester.pump();
      await tester.pump();
      expect(saves.single, ('bug', 'Desk missing'));
      final files = form.sent.last['files'] as List;
      expect(files.last['content'], pixel);
      final evidence = jsonDecode(
        utf8.decode(base64Decode(files.first['content'] as String)),
      );
      expect(evidence['events'], isEmpty);
      expect(evidence.containsKey('attempts'), false);
      expect(evidence['description'], 'Desk missing');
      form.emit({'requestId': 'a', 'outcome': 'failed'});
      await tester.pumpAndSettle();
      form.emit({'requestId': 'b'});
      await tester.pump();
      await tester.pump();
      form.emit({
        'requestId': 'b',
        'outcome': 'started',
        'intent': {'viewId': 'example'},
      });
      await tester.pumpAndSettle();
      expect(saves, hasLength(1));
      expect(attempts.map((a) => a['outcome']), [
        'unknown',
        'failed',
        'unknown',
        'started',
      ]);
      expect(find.text('Save report'), findsNothing);
      await tester.binding.setSurfaceSize(const Size(390, 844));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.tap(find.text('Test'));
      await tester.pumpAndSettle();
      expect(find.text('View Helper'), findsOneWidget);
      await tester.tap(find.text('Save only'));
      await tester.pumpAndSettle();
      expect(saves, hasLength(2));
      expect(form.sent, hasLength(1));
      expect(attempts, hasLength(4));
      await tester.binding.setSurfaceSize(null);
      await tester.pumpWidget(
        MaterialApp(
          theme: workspaceTheme(Brightness.light),
          home: Scaffold(
            body: Builder(
              builder: (context) => TextButton(
                onPressed: () => showDialog<void>(
                  context: context,
                  builder: (_) => BugReportsDialog(api: api, workspace: w),
                ),
                child: const Text('Reports'),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('Reports'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Desk missing'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Start session'));
      await tester.pumpAndSettle();
      expect(form.sent.single, {'appId': 'room-layout', 'saved': true});
      // Tests run as Android, where nothing under the form may be drawn.
      expect(find.byType(BugReportsDialog), findsNothing);
      await tester.tap(find.byTooltip('Close'));
      await tester.pumpAndSettle();
      expect(find.byTooltip('Open the screenshot full size'), findsOneWidget);
      await tester.tap(find.text('Open session'));
      await tester.pumpAndSettle();
      expect(form.lastCommand?['intent'], {'viewId': 'example'});
      form.result = {'status': 'stale'};
      await expectLater(w.openReportAttempt(attempts.last), throwsStateError);
    },
  );
}
