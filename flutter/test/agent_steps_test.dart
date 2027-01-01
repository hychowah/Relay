import 'dart:async';

import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/projects.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/workspace_style.dart';

import 'support/fixture.dart';

Json read(String id, String name, {bool fails = false, String? status}) => {
  'id': id,
  'runId': 'run',
  'name': 'app_call',
  'status': status ?? 'completed',
  'createdAt': '2026-12-09T08:00:02Z',
  'input': {
    'appId': 'files',
    'operation': 'files.read',
    'arguments': {'path': '/notes/$name'},
  },
  'output': status == 'running'
      ? null
      : fails
      ? {'error': 'This path does not exist.'}
      : {
          'data': {'text': 'Keep 90 cm free'},
        },
};

Json snapshot(List<Json> tools, {String run = 'completed', int lines = 1}) => {
  'messages': [
    {
      'id': 'ask',
      'role': 'user',
      'text': 'What do my notes say?',
      'createdAt': '2026-12-09T08:00:00Z',
    },
    if (run == 'completed')
      {
        'id': 'answer',
        'role': 'assistant',
        'text': [for (var i = 0; i < lines; i++) 'Answer line $i'].join('\n\n'),
        'createdAt': '2026-12-09T08:00:09Z',
      },
  ],
  'runs': [
    {'id': 'run', 'status': run, 'startedAt': '2026-12-09T08:00:01Z'},
  ],
  'tools': tools,
};

void main() {
  // A tap that misses its line would prove nothing.
  WidgetController.hitTestWarningShouldBeFatal = true;

  Future<Fixture> open(
    WidgetTester tester,
    Json records, {
    Size size = const Size(1200, 800),
  }) async {
    final f = Fixture();
    f.w
      ..conversationId = 'conversation'
      ..snapshot = ConversationSnapshot.fromJson(records);
    tester.view.physicalSize = size;
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(RelayApp(workspace: f.w, saveDraft: (_) async {}));
    await tester.pump(const Duration(seconds: 1));
    return f;
  }

  Finder said(String text) => find.textContaining(text, findRichText: true);

  testWidgets('steps are counted, open to their facts, and fold into a line', (
    tester,
  ) async {
    String? copied;
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async {
        if (call.method == 'Clipboard.setData') {
          copied = (call.arguments as Map)['text'] as String;
        }
        return null;
      },
    );
    addTearDown(
      () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        null,
      ),
    );
    await open(
      tester,
      snapshot([read('a', 'room.md'), read('b', 'gone.md', fails: true)]),
    );
    expect(find.text('2 steps, 1 failed'), findsOneWidget);
    expect(said('Read room.md'), findsOneWidget);
    expect(said('Could not read gone.md'), findsOneWidget);
    expect(find.text('This path does not exist.'), findsOneWidget);
    expect(find.text('Copy raw data'), findsNothing);

    await tester.tap(said('Read room.md'));
    await tester.pumpAndSettle();
    expect(find.text('/notes/room.md'), findsOneWidget);
    await tester.tap(find.text('Copy raw data'));
    await tester.pump();
    expect(copied, contains('"operation": "files.read"'));
    expect(find.text('Copied'), findsOneWidget);
    await tester.pump(const Duration(seconds: 2));

    await tester.tap(find.text('Open all'));
    await tester.pumpAndSettle();
    expect(find.text('Copy raw data'), findsNWidgets(2));
    await tester.tap(find.text('Close all'));
    await tester.pumpAndSettle();
    expect(find.text('Copy raw data'), findsNothing);

    await tester.tap(find.text('2 steps, 1 failed'));
    await tester.pumpAndSettle();
    expect(said('Read room.md'), findsNothing);

    // The menu shows or hides the steps of every turn.
    Future<void> choose(String item) async {
      await tester.tap(find.byTooltip('Conversation options'));
      await tester.pumpAndSettle();
      await tester.tap(find.text(item));
      await tester.pumpAndSettle();
    }

    await choose('Hide all steps');
    expect(said('Read room.md'), findsNothing);
    await choose('Show all steps');
    expect(said('Read room.md'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a running step turns a ring, and between steps Relay thinks', (
    tester,
  ) async {
    final f = await open(
      tester,
      snapshot([
        read('a', 'room.md'),
        read('b', 'plan.md', status: 'running'),
      ], run: 'running'),
    );
    expect(find.text('Step 2'), findsOneWidget);
    expect(said('Reading plan.md'), findsOneWidget);
    expect(find.text('Waiting for a result'), findsOneWidget);
    expect(find.byType(CircularProgressIndicator), findsOneWidget);
    expect(find.text('Thinking'), findsNothing);

    f.w
      ..snapshot = ConversationSnapshot.fromJson(
        snapshot([read('a', 'room.md'), read('b', 'plan.md')], run: 'running'),
      )
      ..changed();
    await tester.pump();
    expect(find.text('2 steps'), findsOneWidget);
    expect(find.text('Thinking'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('Relay thinks from the moment a message is sent', (tester) async {
    final f = await open(tester, {'messages': []});
    expect(find.text('Thinking'), findsNothing);
    f.w
      ..sending = true
      ..changed();
    await tester.pump();
    expect(find.text('Thinking'), findsOneWidget);

    f.w
      ..snapshot = ConversationSnapshot.fromJson(
        snapshot([read('a', 'room.md')]),
      )
      ..changed();
    await tester.pump();
    expect(find.text('Thinking'), findsOneWidget);

    f.w
      ..sending = false
      ..changed();
    await tester.pump();
    expect(find.text('Thinking'), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('the keyboard opens a step, and the ring stands still where less '
      'motion is asked for', (tester) async {
    tester.platformDispatcher.accessibilityFeaturesTestValue =
        const FakeAccessibilityFeatures(disableAnimations: true);
    addTearDown(tester.platformDispatcher.clearAccessibilityFeaturesTestValue);
    await open(
      tester,
      snapshot([read('a', 'room.md', status: 'running')], run: 'running'),
    );
    final ring = find.byType(CircularProgressIndicator);
    expect(tester.widget<CircularProgressIndicator>(ring).value, isNotNull);
    Focus.of(tester.element(said('Reading room.md'))).requestFocus();
    await tester.pump();
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(find.text('/notes/room.md'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a dialog that the panel opens keeps the workspace theme', (
    tester,
  ) async {
    final f = await open(tester, {
      ...snapshot([read('a', 'room.md')]),
      'memoryRewrites': [
        {
          'proposalId': 'p',
          'runId': 'run',
          'owner': 'Shared',
          'key': 'clearance',
          'before': 'Keep 80 cm free.',
          'proposed': {'content': 'Keep 90 cm free.', 'words': '90 cm'},
        },
      ],
    });
    Color muted(Finder inside) =>
        Theme.of(tester.element(inside)).colorScheme.onSurfaceVariant;
    final own = workspaceTheme(Brightness.light).colorScheme.onSurfaceVariant;
    expect(muted(said('Read room.md')), isNot(own));

    await tester.tap(find.byTooltip('Conversation history'));
    await tester.pumpAndSettle();
    expect(muted(find.byType(TextField).last), own);
    Navigator.of(tester.element(find.byType(TextField).last)).pop();
    await tester.pumpAndSettle();

    await tester.tap(find.byTooltip('This was wrong'));
    await tester.pumpAndSettle();
    expect(muted(find.byType(TextField).last), own);
    Navigator.of(tester.element(find.byType(TextField).last)).pop();
    await tester.pumpAndSettle();

    await tester.tap(find.text('Review changes'));
    await tester.pumpAndSettle();
    expect(muted(find.byType(TextFormField)), own);
    Navigator.of(tester.element(find.byType(TextFormField))).pop();
    await tester.pumpAndSettle();

    unawaited(showProjects(tester.element(said('Read room.md')), f.w, () {}));
    await tester.pumpAndSettle();
    expect(muted(find.text('Projects')), own);
    await tester.pumpWidget(const SizedBox());
  });

  for (final (name, steps, lines) in [('short', 4, 1), ('long', 9, 60)]) {
    testWidgets('a pressed line keeps its place in a $name chat, in every '
        'frame', (tester) async {
      final tools = [for (var i = 0; i < steps; i++) read('t$i', 'note$i.md')];
      await open(
        tester,
        snapshot(tools, lines: lines),
        size: const Size(1200, 1200),
      );
      final list = tester.state<ScrollableState>(
        find
            .ancestor(
              of: find.text('Answer line 0'),
              matching: find.byType(Scrollable),
            )
            .first,
      );
      // The steps in the middle of the panel, the answer's end far below.
      if (lines > 1) {
        list.position.jumpTo(
          list.position.pixels +
              500 -
              tester.getTopLeft(said('Read note3.md')).dy,
        );
        await tester.pump();
      }

      Future<void> press(Finder line) async {
        final at = tester.getTopLeft(line).dy;
        await tester.tap(line);
        for (var frame = 0; frame < 4; frame++) {
          await tester.pump(const Duration(milliseconds: 16));
          expect(tester.getTopLeft(line).dy, moreOrLessEquals(at, epsilon: 1));
        }
      }

      await press(said('Read note3.md'));
      expect(find.text('/notes/note3.md'), findsOneWidget);
      await press(said('Read note2.md'));
      await press(said('Read note3.md'));
      expect(find.text('/notes/note3.md'), findsNothing);
      await press(find.text('$steps steps'));
      await press(find.text('$steps steps'));
      await tester.pumpWidget(const SizedBox());
    });
  }

  for (final (height, steps) in [(1200.0, 5), (1000.0, 3), (900.0, 3)]) {
    testWidgets('a pressed line keeps its place when all $steps steps open and '
        'outgrow a panel $height high', (tester) async {
      await open(
        tester,
        snapshot([for (var i = 0; i < steps; i++) read('t$i', 'note$i.md')]),
        size: Size(1200, height),
      );
      for (final line in [find.text('Open all'), find.text('Close all')]) {
        final at = tester.getTopLeft(line).dy;
        await tester.tap(line);
        for (var frame = 0; frame < 4; frame++) {
          await tester.pump(const Duration(milliseconds: 16));
          final now = tester.getTopLeft(find.text('$steps steps')).dy;
          expect(now, moreOrLessEquals(at, epsilon: 3));
        }
      }
      await tester.pumpWidget(const SizedBox());
    });
  }

  testWidgets('Latest answer shows as soon as what opened is far longer than '
      'the panel, and leads back', (tester) async {
    await open(
      tester,
      snapshot([for (var i = 0; i < 9; i++) read('t$i', 'note$i.md')]),
      size: const Size(1200, 1500),
    );
    final latest = find.text('Latest answer');
    expect(latest, findsNothing);
    await tester.tap(find.text('Open all'));
    await tester.pumpAndSettle();
    expect(latest, findsOneWidget);
    await tester.tap(latest);
    await tester.pumpAndSettle();
    expect(latest, findsNothing);
    expect(find.text('Answer line 0'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'the text being read keeps its place as all steps hide and show',
    (tester) async {
      String time(int turn, int second) => '2026-12-09T08:0$turn:0${second}Z';
      await open(tester, {
        'messages': [
          for (var t = 0; t < 6; t++) ...[
            {
              'id': 'ask$t',
              'role': 'user',
              'text': 'Question $t',
              'createdAt': time(t, 0),
            },
            {
              'id': 'answer$t',
              'role': 'assistant',
              'text': [for (var i = 0; i < 12; i++) 'Turn $t line $i']
                  .join('\n\n'),
              'createdAt': time(t, 9),
            },
          ],
        ],
        'runs': [
          for (var t = 0; t < 6; t++)
            {'id': 'run$t', 'status': 'completed', 'startedAt': time(t, 1)},
        ],
        'tools': [
          for (var t = 0; t < 6; t++)
            for (var i = 0; i < 4; i++)
              {
                ...read('t$t$i', 'note$t$i.md'),
                'runId': 'run$t',
                'createdAt': time(t, 2 + i),
              },
        ],
      }, size: const Size(1200, 900));
      final list = tester
          .state<ScrollableState>(
            find
                .ancestor(
                  of: find.text('Turn 5 line 11'),
                  matching: find.byType(Scrollable),
                )
                .first,
          )
          .position;
      // The line nearest the middle of the list.
      Finder nearest() {
        double off(Finder line) => (tester.getCenter(line).dy - 416).abs();
        return [
          for (var t = 0; t < 6; t++)
            for (var i = 0; i < 12; i++)
              if (find.text('Turn $t line $i').evaluate().isNotEmpty)
                find.text('Turn $t line $i'),
        ].reduce((a, b) => off(a) < off(b) ? a : b);
      }

      for (final (part, select) in [(.3, false), (.5, false), (.7, true)]) {
        if (select) {
          // A turn with selected text stays built, without a place, once it is
          // far out of sight.
          list.jumpTo(0);
          await tester.pumpAndSettle();
          final text = tester.getRect(find.text('Turn 5 line 9'));
          final drag = await tester.startGesture(
            text.centerLeft + const Offset(2, 0),
            kind: PointerDeviceKind.mouse,
          );
          await tester.pump();
          await drag.moveTo(text.centerLeft + const Offset(60, 0));
          await tester.pump();
          await drag.up();
          await tester.pumpAndSettle();
        }
        list.jumpTo(list.maxScrollExtent * part);
        await tester.pumpAndSettle();
        for (final item in ['Hide all steps', 'Show all steps']) {
          final reading = nearest();
          final at = tester.getTopLeft(reading).dy;
          await tester.tap(find.byTooltip('Conversation options'));
          await tester.pumpAndSettle();
          if (select) {
            expect(
              find.text('Turn 5 line 9', skipOffstage: false),
              findsOneWidget,
            );
          }
          await tester.tap(find.text(item));
          for (var frame = 0; frame < 30; frame++) {
            await tester.pump(const Duration(milliseconds: 16));
            expect(
              tester.getTopLeft(reading).dy,
              moreOrLessEquals(at, epsilon: 1),
              reason: '$item at $part, frame $frame',
            );
          }
          await tester.pumpAndSettle();
        }
      }
      await tester.pumpWidget(const SizedBox());
    },
  );
}
