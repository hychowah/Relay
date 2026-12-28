import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/bug_reports.dart';
import 'package:relay_flutter/pages/page_surface.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/report_pictures.dart';

import 'support/fake_page.dart';
import 'support/fixture.dart';

// A one-pixel PNG.
const pixel =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

void main() {
  test(
    'a bug recording keeps actions, changed replies and errors until saved',
    () async {
      final f = Fixture();
      addTearDown(f.w.dispose);
      await f.w.start();
      f.w.recorder.start();
      await f.w.openApp(f.w.apps[1]);
      f.w.recorder.appActivity('room', 'Room', {
        'name': 'zone.select',
        'phase': 'failed',
        'code': 'unknown-zone',
        'appId': 'forged',
        'token': 'private',
        'error': 'private input',
      }, 160);
      await f.w.send('Where is the desk?');
      await f.w.refresh();
      f.w.error = 'Stop failed';
      f.w.changed();
      f.w.recorder.stopPressed(conversationId: f.w.conversationId);
      f.offline = true;
      await expectLater(saveBugReport(f.w, 'Desk missing'), throwsA(anything));
      expect(
        f.w.recorder.recording,
        isFalse,
        reason: 'keep description keys private while retrying',
      );
      f.offline = false;
      final saved = await saveBugReport(
        f.w,
        'Desk missing',
        screenshot: Uint8List.fromList([1, 2]),
      );
      expect(saved, (id: 'report', file: 'bug-reports/report.json'));
      expect(f.w.recorder.recording, isFalse);
      final report = f.bugReport!;
      final row = (report['events'] as List).cast<Json>().singleWhere(
        (e) => e['kind'] == 'app activity',
      );
      expect({...row}..remove('at'), {
        'type': 'page',
        'kind': 'app activity',
        'appId': 'room',
        'tab': 'Room',
        'name': 'zone.select',
        'phase': 'failed',
        'code': 'unknown-zone',
      });
      expect(report['description'], 'Desk missing');
      expect(report['conversationId'], 'conversation');
      expect(report['screenshot'], base64Encode([1, 2]));
      final events = (report['events'] as List).cast<Json>();
      expect(
        events
            .where((event) => event['type'] == 'action')
            .map((e) => e['name']),
        ['open app', 'send message', 'stop pressed'],
      );
      expect(
        events.where((e) => e['path'] == '/api/conversations/conversation'),
        hasLength(1),
        reason: 'identical poll replies are recorded once',
      );
      expect(
        events.where((e) => e['type'] == 'error').map((e) => e['message']),
        ['Stop failed'],
      );
      await f.w.send('After saving');
      expect(f.w.recorder.events.length, events.length);
    },
  );
  test('the background counts a sent message and a typed address, and leaves '
      'out what the page shows', () async {
    final f = Fixture();
    addTearDown(f.w.dispose);
    await f.w.start();
    f.w.recorder.keepRecent();
    addTearDown(f.w.recorder.stop);
    final room = await f.w.openApp(f.w.apps[1]);
    (room.page! as FakePage)
      ..selection = 'marker'
      ..changed(true);
    await f.w.send('marker');
    await f.w.openTyped('marker');
    final noted = {
      for (final event in f.w.recorder.events)
        if (event['type'] == 'action') event['name']: event,
    };
    expect(noted['page changed'], containsPair('context', null));
    expect(noted['send message']!['text'], 'typed 6 characters');
    expect(noted['browser navigate']!['address'], 'typed 6 characters');
  });
  test('a bug report lists the loads each tab\'s ad blocker refused', () async {
    final f = Fixture();
    addTearDown(f.w.dispose);
    await f.w.start();
    await f.w.openApp(f.w.apps[1]);
    final browser = await f.w.openApp(f.w.apps[0]);
    (browser.page! as FakePage).blocking = _Blocking([
      'https://tracker.example/pixel.js',
    ]);
    f.w.recorder.start();
    await saveBugReport(f.w, 'Page broken');
    expect(f.bugReport!['adBlock'], [
      {
        'tab': f.w.tabs.indexOf(browser),
        'site': 'news.example',
        'on': true,
        'blocked': 1,
        'loads': ['https://tracker.example/pixel.js'],
      },
    ]);
  });
  testWidgets('a request the backend never answers fails plainly', (
    tester,
  ) async {
    final api = RelayApi(
      Uri.parse('http://localhost:3250'),
      client: MockClient((_) => Completer<http.Response>().future),
    );
    Object? failure;
    unawaited(
      api.conversationText('c').then<void>((_) {}, onError: (e) => failure = e),
    );
    await tester.pump(const Duration(seconds: 21));
    expect(failure.toString(), 'Relay did not answer in 20 seconds.');
  });

  testWidgets('lists saved reports and opens their event timeline', (
    tester,
  ) async {
    const id = '2026-11-19T01-00-00-000Z-1a2b3c4d';
    // Room for the screenshot above the events.
    tester.view.physicalSize = const Size(800, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final api = RelayApi(
      Uri.parse('http://localhost:3250'),
      client: MockClient((request) async {
        final reply = switch (request.url.path) {
          '/api/bug-reports' => [
            {
              'id': id,
              'savedAt': '2026-11-19T01:00:00.000Z',
              'description': 'Stop did nothing',
              'events': 4,
              'screenshot': true,
            },
          ],
          '/api/bug-reports/$id' => {
            'id': id,
            'description': 'Stop did nothing',
            'startedAt': '2026-11-19T00:59:50.000Z',
            'endedAt': '2026-11-19T01:00:00.000Z',
            'client': {
              'provider': {'mode': 'fixture', 'model': 'Scripted'},
            },
            'events': [
              {
                'at': '2026-11-19T00:59:51.000Z',
                'type': 'action',
                'name': 'stop reply',
              },
              {
                'at': '2026-11-19T00:59:51.500Z',
                'type': 'request',
                'method': 'POST',
                'path': '/api/runs/run/cancel',
                'status': 409,
                'ms': 12,
              },
              {
                'at': '2026-11-19T00:59:52.000Z',
                'type': 'error',
                'message': 'Run already finished',
              },
              {
                'type': 'page',
                'kind': 'app activity',
                'appId': 'room',
                'name': 'zone.select',
                'phase': 'failed',
                'code': 'unknown-zone',
              },
              {'type': 'picture', 'picture': 2, 'tab': 'Desk'},
            ],
          },
          _ => null,
        };
        if ([
          '/api/bug-reports/$id/screenshot',
          '/api/bug-reports/$id/pictures/2',
        ].contains(request.url.path)) {
          return http.Response.bytes(base64Decode(pixel), 200);
        }
        return reply == null
            ? http.Response('Not found', 404)
            : http.Response(jsonEncode(reply), 200);
      }),
    );
    await tester.pumpWidget(MaterialApp(home: BugReportsDialog(api: api)));
    await tester.pumpAndSettle();
    expect(find.text('Stop did nothing'), findsOneWidget);

    await tester.tap(find.text('Stop did nothing'));
    await tester.pumpAndSettle();
    expect(find.textContaining('bug-reports/$id.json'), findsOneWidget);
    expect(find.text('Events (5)'), findsOneWidget);
    expect(
      find.text('room · zone.select · failed · unknown-zone'),
      findsOneWidget,
    );
    expect(find.text('stop reply'), findsOneWidget);
    expect(
      find.text('POST /api/runs/run/cancel → 409 (12 ms)'),
      findsOneWidget,
    );
    expect(find.text('+2.0s'), findsOneWidget);

    await tester.tap(find.text('Run already finished'));
    await tester.pumpAndSettle();
    expect(find.textContaining('"type": "error"'), findsOneWidget);

    // The picture has a size once the engine has decoded it.
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 100)),
    );
    await tester.pump();
    await tester.tap(find.byTooltip('Open the screenshot full size'));
    await tester.pumpAndSettle();
    expect(find.byType(InteractiveViewer), findsOneWidget);
    await tester.tap(find.byTooltip('Close').last);
    await tester.pumpAndSettle();
    expect(find.byType(InteractiveViewer), findsNothing);

    // A page picture loads once its event is opened.
    final event = find.text('Picture · Desk');
    await tester.dragUntilVisible(
      event,
      find.byType(ListView),
      const Offset(0, -100),
    );
    await tester.pumpAndSettle();
    await tester.tap(event);
    await tester.pumpAndSettle();
    expect(
      find.descendant(
        of: find.byType(ReportPicture),
        matching: find.byType(Image),
      ),
      findsOneWidget,
    );

    await tester.tap(find.byTooltip('All reports'));
    await tester.pumpAndSettle();
    expect(find.text('Reports'), findsOneWidget);
  });

  testWidgets('marks a report solved and deletes another', (tester) async {
    final saved = {
      for (final id in ['a', 'b'])
        id: <String, Object?>{
          'id': id,
          'savedAt': '2026-11-19T01:00:00.000Z',
          'description': 'Bug $id',
          'category': 'bug',
          'status': 'open',
          'events': 0,
          'screenshot': false,
        },
    };
    final api = RelayApi(
      Uri.parse('http://localhost:3250'),
      client: MockClient((request) async {
        if (request.url.path == '/api/bug-reports') {
          return http.Response(jsonEncode(saved.values.toList()), 200);
        }
        final id = request.url.pathSegments.last;
        if (request.method == 'GET') {
          return http.Response(jsonEncode({...?saved[id], 'events': []}), 200);
        }
        if (request.method == 'PATCH') {
          saved[id]!.addAll((jsonDecode(request.body) as Map).cast());
          return http.Response(jsonEncode(saved[id]), 200);
        }
        saved.remove(id);
        return http.Response('', 204);
      }),
    );
    await tester.pumpWidget(MaterialApp(home: BugReportsDialog(api: api)));
    await tester.pumpAndSettle();
    expect(find.text('2 open · 0 solved'), findsOneWidget);

    await tester.tap(find.byTooltip('Mark solved').first);
    await tester.pumpAndSettle();
    expect(saved['a']!['status'], 'solved');
    expect(find.text('1 open · 1 solved'), findsOneWidget);
    expect(find.byTooltip('Mark open'), findsOneWidget);

    // Moving b to requests leaves a alone under Bug.
    await tester.tap(find.text('Bug b'));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Change category'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Request').last);
    await tester.pumpAndSettle();
    expect(saved['b']!['category'], 'request');
    await tester.tap(find.byTooltip('All reports'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Bug (1)'));
    await tester.pumpAndSettle();
    expect(find.text('Bug a'), findsOneWidget);
    expect(find.text('Bug b'), findsNothing);
    expect(find.text('0 open · 1 solved'), findsOneWidget);
    await tester.tap(find.text('Request (1)'));
    await tester.pumpAndSettle();
    expect(find.text('Bug a'), findsNothing);
    expect(find.text('Bug b'), findsOneWidget);
    await tester.tap(find.text('All (2)'));
    await tester.pumpAndSettle();

    await tester.tap(find.byTooltip('Delete report').last);
    await tester.pumpAndSettle();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.tap(find.text('Delete'));
    await tester.pumpAndSettle();
    expect(saved.keys, ['a']);
    expect(find.text('Bug b'), findsNothing);
    expect(find.text('0 open · 1 solved'), findsOneWidget);
  });
}

class _Blocking implements PageBlocking {
  _Blocking(this.blockedLoads);
  @override
  final List<String> blockedLoads;
  @override
  String get site => 'news.example';
  @override
  bool get on => true;
  @override
  int get blocked => blockedLoads.length;
  @override
  Future<void> toggle() async {}
  @override
  Future<bool> navigating(String url) async => true;
  @override
  void openedBy(Uri opener, void Function() close) {}
  @override
  void openedTab() {}
  @override
  void started(String url) {}
  @override
  void dispose() {}
}
