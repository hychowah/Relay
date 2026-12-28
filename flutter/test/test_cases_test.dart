import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/evaluation/test_cases.dart';
import 'package:relay_flutter/evaluation/version_names.dart';

import 'support/fixture.dart';
import 'support/invented_cases.dart';

Json comparison(
  List<Json> sides, {
  String kind = 'retrieval',
  String status = 'done',
  int counted = 7,
  int unjudged = 0,
  String? permission,
}) => {
  'id': 'comparison',
  'at': '2026-12-27T13:02:00.000Z',
  'kind': kind,
  'status': status,
  'sides': sides,
  'cases': 3,
  'counted': counted,
  'unjudged': unjudged,
  if (permission != null) 'permission': {'state': permission},
};

void main() {
  /// The rows' first lines, from the top.
  List<String> titles(WidgetTester tester, Iterable<String> of) => [...of]
    ..removeWhere((text) => find.text(text).evaluate().isEmpty)
    ..sort(
      (a, b) => tester
          .getTopLeft(find.text(a))
          .dy
          .compareTo(tester.getTopLeft(find.text(b)).dy),
    );

  testWidgets(
    'the menu opens the test cases on a computer, and nothing of them goes into a bug recording',
    (tester) async {
      final f = Fixture();
      f.service = (request) => switch (request.url.path) {
        '/api/cases' => f.reply({
          'off': null,
          'cases': [testCase('Which paint?')],
        }),
        '/api/comparisons' => f.reply([]),
        _ => null,
      };
      await f.w.start();
      tester.view
        ..physicalSize = const Size(1280, 860)
        ..devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        RelayApp(workspace: f.w, saveDraft: (_) async {}),
      );
      await tester.pumpAndSettle();
      f.w.recorder.start();
      await tester.tap(find.byTooltip('Workspace menu'));
      await tester.pumpAndSettle();
      final entry = find.widgetWithText(MenuItemButton, 'Test cases');
      if (defaultTargetPlatform == TargetPlatform.android) {
        expect(entry, findsNothing);
      } else {
        await tester.tap(entry);
        await tester.pumpAndSettle();
        expect(find.text('Which paint?'), findsOneWidget);
        final kept = jsonEncode(f.w.recorder.report);
        expect(kept, contains('testCases'), reason: 'only that it was opened');
        expect(kept, isNot(contains('Which paint')));
        expect(kept, isNot(contains('/api/cases')));
      }
      await tester.pumpWidget(const SizedBox());
    },
    variant: const TargetPlatformVariant({
      TargetPlatform.macOS,
      TargetPlatform.android,
    }),
  );

  testWidgets('each part has its test cases, new ones first and then the '
      'newest, with who reported each', (tester) async {
    final relay = InventedCases()
      ..cases = [
        testCase('Being made', status: 'preparing'),
        testCase('For later', status: 'deferred'),
        testCase(
          'Older',
          reports: [report(by: 'agent', at: '25')],
        ),
        testCase(
          'Newer',
          reports: [
            report(at: '24'),
            report(kind: 'project', at: '26'),
          ],
        ),
        testCase('No use', status: 'dismissed'),
        testCase('Paint', status: 'confirmed'),
        testCase('Torque', status: 'confirmed', heldBack: true),
        testCase('Hidden', status: 'confirmed', unavailable: 'trash'),
        testCase('Moved', status: 'confirmed', unavailable: 'project'),
      ];
    await relay.open(tester);
    expect(titles(tester, relay.cases.map((item) => item['id'] as String)), [
      'Newer',
      'Older',
      'For later',
      'Being made',
    ]);
    for (final text in ['To review  4', 'Confirmed  4', 'Comparisons  0']) {
      expect(find.text(text), findsOneWidget);
    }
    expect(
      find.textContaining('You put the question in another project'),
      findsOneWidget,
    );
    expect(find.textContaining('1 more report'), findsOneWidget);
    expect(find.textContaining('The agent marked the answer'), findsOneWidget);
    await tester.tap(find.textContaining('Taken out (1)'));
    await tester.pumpAndSettle();
    expect(find.text('No use'), findsOneWidget);

    await tester.tap(find.text('Confirmed  4'));
    await tester.pumpAndSettle();
    expect(find.text('Paint'), findsOneWidget);
    expect(find.text('Held back'), findsOneWidget);
    expect(find.text('This test cannot be used now'), findsNWidgets(2));
    expect(find.textContaining('Restore the chat'), findsOneWidget);
    expect(find.textContaining('in another project now'), findsOneWidget);
  });

  testWidgets('each part says while it is empty how it gets filled, and a '
      'Relay that makes no test cases says why', (tester) async {
    final relay = InventedCases();
    await relay.open(tester);
    expect(find.text('Nothing to review'), findsOneWidget);
    expect(find.textContaining('This was wrong'), findsOneWidget);
    await tester.tap(find.text('Confirmed  0'));
    await tester.pumpAndSettle();
    expect(find.text('No confirmed tests'), findsOneWidget);
    await tester.tap(find.text('Comparisons  0'));
    await tester.pumpAndSettle();
    expect(find.text('No comparisons'), findsOneWidget);

    relay.off = 'Other accounts can open the folder.';
    await tester.tap(find.byTooltip('Read again'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Other accounts can open'), findsOneWidget);
    expect(find.text('No comparisons'), findsNothing);
    expect(find.text('Start a comparison'), findsNothing);
  });

  testWidgets('what goes away elsewhere goes away here too, and a Relay that '
      'does not answer is told', (tester) async {
    final relay = InventedCases()..cases = [testCase('Which paint?')];
    await relay.open(tester);
    relay.cases = [testCase('Which paint?', unavailable: 'trash')];
    await tester.pump(const Duration(seconds: 6));
    await tester.pumpAndSettle();
    expect(find.text('Which paint?'), findsNothing);
    expect(find.text('This test cannot be used now'), findsOneWidget);
    expect(relay.comparisonsRead, 1, reason: 'slow, and not on the screen');
    relay.down = true;
    await tester.pump(const Duration(seconds: 6));
    await tester.pumpAndSettle();
    expect(find.textContaining('may be out of date'), findsOneWidget);
  });

  testWidgets('a question that is forgotten while a test or a comparison is '
      'open is not there on the way back, also not from a slow read', (
    tester,
  ) async {
    for (final row in ['Which paint?', 'The version in the command’s folder']) {
      final relay = InventedCases()
        ..cases = [testCase('Which paint?'), testCase('Which glue?')]
        ..comparisons = [
          comparison([side('@.')])..['id'] = 'compared',
        ]
        ..opened['Which paint?'] = openedCase('Which paint?')
        ..compared['compared'] = openedComparison({});
      await relay.open(tester);
      if (row != 'Which paint?') {
        await tester.tap(button('Comparisons  1'));
        await tester.pumpAndSettle();
      }
      // The list is read while something opens.
      final slow = relay.holdsReads = Completer();
      await tester.pump(const Duration(seconds: 5));
      relay.holdsReads = null;
      await tester.tap(find.text(row));
      await tester.pumpAndSettle();
      expect(find.byTooltip('Back'), findsOneWidget);
      relay.cases.first['question'] = null;
      final next = relay.holdsReads = Completer();
      await tester.tap(find.byTooltip('Back'));
      await tester.pump();
      if (row != 'Which paint?') {
        expect(find.byType(LinearProgressIndicator), findsOneWidget);
      }
      for (final read in [slow, next]) {
        expect(find.text('Which paint?'), findsNothing);
        read.complete();
        for (var frame = 0; frame < 5; frame++) {
          await tester.pump(const Duration(milliseconds: 10));
          expect(find.text('Which paint?'), findsNothing);
        }
      }
      await tester.pumpAndSettle();
      // The keyboard is at the row that was opened.
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(find.byTooltip('Back'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    }
  });

  testWidgets('a decision goes on to the next test also when the list was '
      'being read', (tester) async {
    final relay = InventedCases()
      ..cases = [testCase('one'), testCase('two')]
      ..opened['one'] = openedCase('one')
      ..opened['two'] = openedCase('two');
    await relay.open(tester);
    final slow = relay.holdsReads = Completer();
    await tester.pump(const Duration(seconds: 5));
    relay.holdsReads = null;
    await tester.tap(find.text('one'));
    await tester.pumpAndSettle();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.tap(button('Dismiss'));
    await tester.pump(const Duration(milliseconds: 100));
    expect(find.byType(LinearProgressIndicator), findsOneWidget);
    slow.complete();
    await tester.pumpAndSettle();
    expect(find.text('Test case'), findsOneWidget);
    expect(find.textContaining('Dismissed. That test'), findsOneWidget);
    // Escape closes, also while the list is not there yet.
    final last = relay.holdsReads = Completer();
    await tester.tap(find.byTooltip('Back'));
    await tester.pump();
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    last.complete();
    await tester.pumpAndSettle();
    expect(find.byType(TestCasesDialog), findsNothing);
  });

  testWidgets('a comparison is listed with its versions, its state and how '
      'many were right, and the commands can be copied', (tester) async {
    final relay = InventedCases()
      ..comparisons = [
        comparison(
          [
            side('deepseek-flash:3@.', model: 'deepseek-flash', times: 3),
            side(
              'deepseek-flash:3@.+schedule=../quick',
              model: 'deepseek-flash',
              times: 3,
            ),
          ],
          kind: 'manager',
          status: 'running',
          counted: 0,
          permission: 'waiting',
        ),
        comparison([
          side('recorded:2@.', right: 9, times: 2, model: 'recorded'),
          side('recorded:2@../old', right: 14, times: 2, model: 'recorded'),
        ], kind: 'manager'),
        comparison([
          side('@.', right: 5),
          side('@7fae21c09b', right: 4),
        ], status: 'stopped'),
        comparison([side('@.', right: 2), side('@b', right: 7)], unjudged: 2),
      ];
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
    await relay.open(tester, size: const Size(1280, 1400));
    await tester.tap(find.text('Comparisons  4'));
    await tester.pumpAndSettle();
    expect(find.text('Waits for your permission'), findsOneWidget);
    expect(find.text('Running'), findsNothing);
    expect(find.text('Stopped'), findsOneWidget);
    expect(find.text('2 to judge'), findsOneWidget);
    expect(find.text('The same, with another schedule'), findsOneWidget);
    expect(find.text('deepseek-flash:3@.+schedule=../quick'), findsOneWidget);
    expect(find.textContaining('B: right 14 of 14 times'), findsOneWidget);
    expect(find.textContaining('A: 5 of 7 checks right'), findsOneWidget);
    expect(
      find.textContaining('A: 2 of 7'),
      findsNothing,
      reason: 'it could tell which version the one to judge is from',
    );

    await tester.tap(find.text('Copy').first);
    await tester.pump();
    expect(copied, endsWith('--private retrieval @. @FOLDER'));
    expect(find.text('Copied'), findsOneWidget);
    await tester.pump(const Duration(seconds: 3));
    expect(find.text('Copied'), findsNothing);
  });

  testWidgets('the keyboard reaches all of it in the smallest window, also '
      'with long texts', (tester) async {
    final long = 'Which screws hold the cover of the hand? ' * 12;
    final relay = InventedCases()
      ..cases = [testCase(long), testCase('No use', status: 'dismissed')]
      ..comparisons = [
        comparison(
          [
            side('deepseek-flash@${'/long' * 60}', model: 'deepseek-flash'),
            side('gpt-6.2-sol@.', model: 'gpt-6.2-sol'),
          ],
          kind: 'manager',
          status: 'running',
          unjudged: 2,
          permission: 'waiting',
        ),
      ];
    await relay.open(tester, size: const Size(720, 600));

    await tabTo(tester, find.widgetWithText(ListTile, _takenOut));
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(find.text('No use'), findsOneWidget);
    await tabTo(tester, button('Comparisons  1'));
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(find.text('Waits for your permission'), findsOneWidget);
    await tabTo(tester, button('Copy').last);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(find.byType(TestCasesDialog), findsNothing);
  });

  test('a version has a plain name from what the command was given', () {
    List<String> names(List<String> sides, [List<String?>? models]) =>
        versionNames([
          for (final (index, name) in sides.indexed)
            side(name, model: models?[index]),
        ]);
    expect(names(['@.', '@. +ranking=../other', '@../quick/']), [
      'The version in the command’s folder',
      'The same, with another order of results',
      'The version in the folder “quick”',
    ]);
    expect(names(['+search=a', '+search=a+ranking=b+schedule=c']), [
      'The version in the command’s folder, with another search',
      'The same, with 2 other parts',
    ]);
    expect(names(['@7fae21c09b4d', '@7fae21c09b4d+invented=x']), [
      'The kept release 7fae21c0',
      'The same, with another invented',
    ]);
    expect(
      names(
        ['recorded', 'deepseek-flash:3@.+schedule=x'],
        ['recorded', 'deepseek-flash'],
      ),
      [
        'The version in the command’s folder, with the original calls played back',
        'The same, with another schedule and the model deepseek-flash',
      ],
    );
  });
}

const _takenOut =
    'Taken out (1): dismissed or withdrawn. No comparison uses them.';
