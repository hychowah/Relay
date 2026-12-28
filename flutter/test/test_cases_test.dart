import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/test_cases.dart';
import 'package:relay_flutter/version_names.dart';
import 'package:relay_flutter/workspace_style.dart';

import 'support/fixture.dart';

/// An invented Relay with these test cases and comparisons.
class InventedCases {
  String? off;
  bool down = false;
  int comparisonsRead = 0;
  List<Json> cases = [], comparisons = [];

  late final api = RelayApi(
    Uri.parse('http://relay'),
    client: MockClient((request) async {
      if (down) return http.Response('No', 503);
      return http.Response.bytes(
        utf8.encode(
          jsonEncode(switch (request.url.path) {
            '/api/cases' => {'off': off, 'cases': cases},
            '/api/comparisons' => () {
              comparisonsRead++;
              return comparisons;
            }(),
            _ => throw StateError('${request.url}'),
          }),
        ),
        200,
      );
    }),
  );

  Future<void> open(
    WidgetTester tester, {
    Size size = const Size(1280, 860),
  }) async {
    tester.view
      ..physicalSize = size
      ..devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      MaterialApp(
        theme: workspaceTheme(Brightness.light),
        home: Builder(
          builder: (context) => TextButton(
            onPressed: () => showDialog<void>(
              context: context,
              builder: (_) => TestCasesDialog(api: api),
            ),
            child: const Text('Open'),
          ),
        ),
      ),
    );
    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();
  }
}

Json report({String by = 'user', String kind = 'wrong', String at = '27'}) => {
  'by': by,
  'kind': kind,
  'at': '2026-12-${at}T10:05:00.000Z',
  'withdrawnAt': null,
};

Json testCase(
  String question, {
  String status = 'candidate',
  bool heldBack = false,
  String? unavailable,
  List<Json>? reports,
}) => {
  'id': question,
  'status': status,
  'createdAt': '2026-12-20T10:00:00.000Z',
  'reports': reports ?? [report()],
  'heldBack': heldBack,
  if (unavailable == null) 'question': question else 'unavailable': unavailable,
};

Json side(String name, {int right = 0, int times = 1, String? model}) => {
  'name': name,
  'right': right,
  'times': times,
  'model': ?model,
};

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
        comparison(
          [side('@.', right: 5), side('@7fae21c09b', right: 4)],
          status: 'stopped',
          unjudged: 2,
        ),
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
    await tester.tap(find.text('Comparisons  3'));
    await tester.pumpAndSettle();
    expect(find.text('Waits for your permission'), findsOneWidget);
    expect(find.text('Running'), findsNothing);
    expect(find.text('Stopped'), findsOneWidget);
    expect(find.text('2 to judge'), findsOneWidget);
    expect(find.text('The same, with another schedule'), findsOneWidget);
    expect(find.text('deepseek-flash:3@.+schedule=../quick'), findsOneWidget);
    expect(find.textContaining('A: 5 of 7 right'), findsOneWidget);
    expect(find.textContaining('B: 14 of 14 right'), findsOneWidget);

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

    /// Presses Tab until [there], as someone without a mouse does.
    Future<void> tabTo(Finder there) async {
      bool reached() {
        final focus = FocusManager.instance.primaryFocus?.context;
        return focus != null &&
            find
                .ancestor(
                  of: find.byElementPredicate((element) => element == focus),
                  matching: there,
                )
                .evaluate()
                .isNotEmpty;
      }

      for (var i = 0; i < 30 && !reached(); i++) {
        await tester.sendKeyEvent(LogicalKeyboardKey.tab);
        await tester.pump();
      }
      expect(reached(), isTrue);
    }

    await tabTo(find.widgetWithText(ListTile, _takenOut));
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(find.text('No use'), findsOneWidget);
    await tabTo(
      find.ancestor(
        of: find.text('Comparisons  1'),
        matching: find.byWidgetPredicate((widget) => widget is TextButton),
      ),
    );
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(find.text('Waits for your permission'), findsOneWidget);
    await tabTo(
      find.ancestor(
        of: find.text('Copy').last,
        matching: find.byWidgetPredicate((widget) => widget is TextButton),
      ),
    );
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
      'The version in this folder',
      'The same, with another order of results',
      'The version in the folder “quick”',
    ]);
    expect(names(['+search=a', '+search=a+ranking=b+schedule=c']), [
      'The version in this folder, with another search',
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
        'The version in this folder, with the original calls played back',
        'The same, with another schedule and the model deepseek-flash',
      ],
    );
  });
}

const _takenOut =
    'Taken out (1): dismissed or withdrawn. No comparison uses them.';
