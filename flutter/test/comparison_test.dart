import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/evaluation/compared.dart';
import 'package:relay_flutter/evaluation/comparison_words.dart';
import 'package:relay_flutter/relay_api.dart';

import 'support/invented_cases.dart';

void main() {
  Future<InventedCases> open(
    WidgetTester tester,
    Json view, {
    Size size = const Size(1280, 2400),
    Brightness brightness = Brightness.light,
    void Function(InventedCases relay)? before,
  }) async {
    final relay = InventedCases()
      ..cases = [
        for (final item in view['cases'] as List)
          testCase(item['id'] as String, status: 'confirmed'),
      ]
      ..comparisons = [
        {...view, 'cases': (view['cases'] as List).length},
      ]
      ..compared['compared'] = view;
    for (final item in view['cases'] as List) {
      for (final tried in item['sides'] as List) {
        relay.found[tried['attempt'] as String] = [
          for (final check in tried['checks'] as List)
            foundFor(check['id'] as String, 'Given in ${tried['attempt']}'),
        ];
      }
    }
    before?.call(relay);
    await relay.open(tester, size: size, brightness: brightness);
    await tester.tap(find.text('Comparisons  1'));
    await tester.pumpAndSettle();
    await tester.tap(find.byIcon(Icons.chevron_right));
    await tester.pumpAndSettle();
    return relay;
  }

  Future<void> readAgain(WidgetTester tester) async {
    await tester.pump(const Duration(seconds: 6));
    await tester.pumpAndSettle();
  }

  /// A moment after the last result came.
  Future<void> press(WidgetTester tester, String label) async {
    await tester.pump(const Duration(milliseconds: 500));
    await tester.tap(button(label));
    await tester.pumpAndSettle();
  }

  /// All that the screen says, with its tooltips and what a screen reader says.
  String said(WidgetTester tester) => [
    for (final text in tester.widgetList<RichText>(find.byType(RichText)))
      text.text.toPlainText(),
    for (final tip in tester.widgetList<Tooltip>(find.byType(Tooltip)))
      tip.message ?? '',
    for (final item in tester.widgetList<Semantics>(find.byType(Semantics)))
      item.properties.label ?? '',
  ].join('\n');

  testWidgets('a comparison shows the totals, what differs, the different test '
      'cases first and each question when unfolded', (tester) async {
    final view = openedComparison({
      'Same everywhere': [
        ['right'],
        ['right'],
      ],
      'Another order': [
        ['right', 'not ready'],
        ['wrong', 'out of reach'],
      ],
    });
    view['sides'][0]['better'] = 1;
    view['leftOut'] = {'disputed': 1, 'incomplete': 2, 'unseen': 0};
    view['lacks'] = {'tools': 2, 'calls': 1, 'invented': 1};
    view['removed'] = 1;
    view['cases'][1]['sides'][0]['checks'][0]['measured'] = measured();
    final relay = await open(tester, view);
    expect(find.text('Totals: 3 checks on 2 test cases'), findsOneWidget);
    for (final label in [
      'Right, A: 2',
      'Right, B: 1',
      'Wrong, B: 1',
      'Not there yet, A: 1',
      'Out of reach, B: 1',
      'Right where another was not, A: 1',
    ]) {
      expect(find.bySemanticsLabel(label), findsOneWidget, reason: label);
    }
    expect(
      find.textContaining(
        'Only one thing differs: the order of what it finds (ranking). So a difference',
        findRichText: true,
      ),
      findsOneWidget,
    );
    expect(
      tester.getTopLeft(find.text('Another order')).dy,
      lessThan(tester.getTopLeft(find.text('Same everywhere')).dy),
    );
    expect(find.text('Different'), findsOneWidget);
    expect(find.textContaining('1 not confirmed · 2 lack'), findsOneWidget);
    expect(
      find.text(
        'What is lacking: a reply used an app or a screenshot, and that cannot be repeated (2); not all that the model did then was recorded (1); something from that time is missing (1).',
      ),
      findsOneWidget,
    );
    expect(find.textContaining('1 try is gone'), findsOneWidget);
    expect(find.textContaining('--open compared'), findsOneWidget);

    await tester.tap(find.text('Another order'));
    await tester.pumpAndSettle();
    expect(find.text('The question of check 0'), findsOneWidget);
    expect(
      find.textContaining('Given in Another-order1', findRichText: true),
      findsNWidgets(2),
    );
    expect(
      find.textContaining(
        'It gave 102 memories, 8892 characters in all, in 3.2 ms. The needed one was number 102 of 102 in what every answer gets and number 1 of 20 in a search. 1 value beside it says something else',
      ),
      findsOneWidget,
    );
    expect(button('It is right'), findsNothing, reason: 'Relay could tell');
    final lists = relay.casesRead, reads = relay.comparisonReads;
    await readAgain(tester);
    expect((relay.casesRead, relay.comparisonReads), (lists, reads + 1));
  });

  testWidgets('a result is judged without a word of its version, and the '
      'results come after the last one', (tester) async {
    final view = openedComparison(
      {
        'Which paint?': [
          ['to review', 'right'],
          ['to review', 'wrong'],
        ],
      },
      kind: 'manager',
      sides: [
        side('deepseek-flash@.', model: 'deepseek-flash'),
        side('gpt-6.2-sol@../quick', model: 'gpt-6.2-sol'),
      ],
    );
    for (final (index, tried) in (view['cases'][0]['sides'] as List).indexed) {
      tried['checks'][0]['measured'] = measured();
      tried['usd'] = 0.0123;
      tried['ms'] = 4567;
      tried['timing'] = {
        'usableMs': 3000 + index,
        'neededMs': 4000,
        'replyMs': 6000,
        'lateMs': 0,
        'alsoSaved': 0,
        'unknown': <String>[],
      };
    }
    // The version in the second place has the first of the random ids.
    view['cases'][0]['sides'][0]['attempt'] = 'z';
    view['cases'][0]['sides'][1]['attempt'] = 'a';
    final relay = await open(tester, view);
    void blind(String gave, String place) {
      final all = said(tester);
      expect(all, contains('Please judge: $place'));
      expect(all, contains(gave));
      expect(all, contains('20 mm'));
      for (final tell in [
        ...['deepseek', 'gpt', 'quick', 'folder', 'recorded', 'Totals'],
        ...[
          r'$',
          '0.0123',
          '4.6',
          '3.0 s',
          '6.0 s',
          'Reply time',
          'Cost',
          '8892',
        ],
      ]) {
        expect(all, isNot(contains(tell)));
      }
      for (final letter in ['A', 'B']) {
        expect(find.text(letter), findsNothing);
      }
    }

    blind('Given in a', '1 of 2');
    // Twice at once: the second is not for the one that comes next.
    await tester.pump(const Duration(milliseconds: 500));
    await tester.tap(button('Wrong'));
    await tester.tap(button('Wrong'));
    await tester.pumpAndSettle();
    expect(said(tester), contains('Given in z'));
    await tester.tap(button('Wrong'));
    await tester.pumpAndSettle();
    expect(relay.sent, hasLength(1));
    expect(relay.sent.single.$1, 'POST /api/attempts/a/verdicts');
    expect(relay.sent.single.$2, {'check': 'check 0', 'result': 'wrong'});
    blind('Given in z', '2 of 2');
    await press(tester, 'Right');
    expect(relay.sent.last.$1, 'POST /api/attempts/z/verdicts');
    expect(find.textContaining('That was the last one'), findsOneWidget);
    expect(find.bySemanticsLabel('Right, A: 2'), findsOneWidget);
    expect(find.bySemanticsLabel('Wrong, B: 2'), findsOneWidget);

    await tester.tap(find.text('Which paint?'));
    await tester.pumpAndSettle();
    expect(find.text('right, you said'), findsOneWidget);
    expect(find.textContaining(r'Cost: $0.0123'), findsNWidgets(2));
    expect(find.textContaining('used after 3.0 s'), findsNWidgets(2));
    // Twice on the same place, which must not say the opposite.
    final at = tester.getCenter(button('It is right').last);
    await tester.tapAt(at);
    await tester.pumpAndSettle();
    await tester.tapAt(at);
    await tester.pumpAndSettle();
    expect(find.text('right, you said'), findsNWidgets(2));
    expect(relay.sent, hasLength(3));
  }, semanticsEnabled: true);

  testWidgets('who wants to can see the results before the last one, and go '
      'on judging', (tester) async {
    final relay = await open(
      tester,
      openedComparison({
        'One': [
          ['to review'],
          ['right'],
        ],
      }),
    );
    await press(tester, 'Show the results now');
    expect(
      find.textContaining('1 to judge.', findRichText: true),
      findsOneWidget,
    );
    await press(tester, 'Judge');
    expect(find.text('Please judge: 1 of 1'), findsOneWidget);
    relay.down = true;
    await press(tester, 'Right');
    expect(
      find.textContaining('did not count, press again', findRichText: true),
      findsOneWidget,
    );
    relay.down = false;
    await press(tester, 'Right');
    expect(find.text('Totals: 1 check on 1 test case'), findsOneWidget);
  });

  testWidgets('while a comparison runs it can be scored again, and a test case '
      'that is not finished says nothing of its results', (tester) async {
    final view = openedComparison({
      'Done': [
        ['right'],
        ['wrong'],
      ],
      'Half': [
        ['to review'],
        ['running'],
      ],
    }, status: 'running')..['unjudged'] = 0;
    final relay = await open(tester, view);
    expect(find.text('Running'), findsOneWidget);
    expect(find.text('Not finished yet: 1 of 2 tries done.'), findsOneWidget);
    expect(find.textContaining('No result counts'), findsNothing);
    expect(find.text('1 to be judged'), findsNothing);
    await press(tester, 'Score again');
    expect(relay.sent.single.$1, 'POST /api/comparisons/compared/score');
    expect(find.textContaining('Scored again'), findsOneWidget);
    view['outdated'] = 2;
    await readAgain(tester);
    expect(
      find.textContaining('2 checks have no result', findRichText: true),
      findsOneWidget,
    );
    expect(find.widgetWithText(FilledButton, 'Score again'), findsOneWidget);
    // It is finished, and so there is one to judge.
    final half = view['cases'][1]['sides'][1] as Json;
    half
      ..['status'] = 'done'
      ..['checks'] = [
        {'id': 'check 0', 'role': 'flagged', 'result': 'right', 'by': 'relay'},
      ];
    view['cases'][1]['counted'] = ['check 0'];
    view['counted'] = 2;
    relay.found[half['attempt'] as String] = [];
    view
      ..['status'] = 'done'
      ..['outdated'] = 0
      ..['unjudged'] = 1;
    await readAgain(tester);
    expect(find.text('Please judge: 1 of 1'), findsOneWidget);
  });

  testWidgets('a result that does not count is not there to be judged', (
    tester,
  ) async {
    final view = openedComparison({
      'Which paint?': [
        ['to review'],
        ['wrong'],
      ],
    });
    view['cases'][0]['counted'] = <String>[];
    await open(tester, view);
    await tester.tap(find.text('Which paint?'));
    await tester.pumpAndSettle();
    expect(
      find.textContaining('This question does not count here'),
      findsOneWidget,
    );
    expect(button('It is right'), findsNothing);
  });

  testWidgets('a comparison of an older Relay, which does not name the checks '
      'that count, opens with its results', (tester) async {
    final view = openedComparison({
      'Which paint?': [
        ['to review'],
        ['wrong'],
      ],
    });
    (view['cases'][0] as Json).remove('counted');
    await open(tester, view);
    await tester.tap(find.text('Which paint?'));
    await tester.pumpAndSettle();
    expect(find.text('The question of check 0'), findsOneWidget);
    expect(find.textContaining('does not count'), findsNothing);
    expect(button('It is right'), findsOneWidget);
  });

  testWidgets('a test case that cannot be used, what a forget took and a '
      'comparison that is gone show no text', (tester) async {
    final view = openedComparison({
      'Which paint?': [
        ['to review'],
        ['right'],
      ],
    });
    final relay = await open(tester, view);
    expect(find.text('The question of check 0'), findsOneWidget);
    await press(tester, 'Show the results now');
    await tester.tap(find.text('Which paint?'));
    await tester.pumpAndSettle();
    expect(find.text('The question of check 0'), findsOneWidget);
    relay.cases.single['question'] = null;
    view['cases'][0]['unavailable'] = 'trash';
    view['counted'] = 0;
    view['cases'][0]['sides'] = [
      for (final tried in view['cases'][0]['sides'] as List)
        {...tried as Json, 'checks': <Json>[]},
    ];
    view['unjudged'] = 0;
    await readAgain(tester);
    expect(find.text('The question of check 0'), findsNothing);
    expect(find.text('Which paint?'), findsNothing);
    expect(find.text('This test case cannot be used now'), findsOneWidget);
    expect(find.textContaining('No result counts.'), findsOneWidget);
    expect(find.textContaining('Restore the chat'), findsOneWidget);
    view['cases'] = <Json>[];
    view['removed'] = 2;
    await readAgain(tester);
    expect(find.text('Nothing of its test cases is left.'), findsOneWidget);
    expect(find.textContaining('2 tries are gone'), findsOneWidget);
    relay.compared.clear();
    await readAgain(tester);
    expect(find.text('This comparison is gone'), findsOneWidget);
    expect(find.text('Score again'), findsNothing);
  });

  testWidgets('beside the original calls the reply tells the version, so it '
      'shows only on request', (tester) async {
    final relay = await open(
      tester,
      openedComparison(
        {
          'One': [
            ['to review'],
            ['right'],
          ],
        },
        kind: 'manager',
        sides: [
          side('recorded@.', model: 'recorded'),
          side('deepseek-flash@.', model: 'deepseek-flash'),
        ],
      ),
      before: (relay) => relay.found['One0']!.single['reply'] = null,
    );
    expect(find.textContaining('model replied'), findsNothing);
    await tester.tap(button('Show the reply. It can tell the version.'));
    await tester.pumpAndSettle();
    expect(find.textContaining('No model was asked'), findsOneWidget);
    expect(relay.sent, isEmpty);
  });

  testWidgets('several tries, and each state and word, also ones that the '
      'screen does not know', (tester) async {
    final view = openedComparison(
      {
        'Three times': [
          ['right'],
          ['wrong'],
          ['right'],
          ['wrong'],
          ['right'],
          ['wrong'],
        ],
        'Not to the end': [
          ['failed'],
          ['ended'],
          ['right'],
          ['unheard of'],
          ['invented'],
          ['not tested'],
        ],
        'Never': [
          ...[
            for (var i = 0; i < 3; i++) ['failed'],
          ],
          ...[
            for (var i = 0; i < 3; i++) ['ended'],
          ],
        ],
      },
      kind: 'manager',
      sides: [
        side('deepseek-flash:3@.', model: 'deepseek-flash', times: 3),
        side('deepseek-flash:3@b', model: 'deepseek-flash', times: 3),
      ],
      status: 'invented',
    );
    view['differs'] = ['search', 'invented'];
    view['cause'] = null;
    view['cases'][0]['chatSearch'] = null;
    view['cases'][0]['sides'][0]['timing'] = {
      'usableMs': null,
      'neededMs': null,
      'replyMs': 1000,
      'lateMs': 700,
      'alsoSaved': 1,
      'unknown': [
        ...['usable', 'needed', 'reply', 'answer', 'chats', 'tools'],
        ...['check', 'refused', 'elsewhere', 'invented'],
      ],
    };
    await open(tester, view);
    expect(find.text('In another state'), findsOneWidget);
    expect(find.text('in a state that this app does not know'), findsOneWidget);
    expect(find.text('1 a result that this app does not know'), findsOneWidget);
    expect(find.textContaining('invented'), findsOneWidget, reason: 'the part');
    expect(
      find.textContaining(
        '2 things differ: what a search finds (search); a part that this app has no words for (invented)',
        findRichText: true,
      ),
      findsOneWidget,
    );
    expect(
      find.text('did not finish: this version failed on it'),
      findsOneWidget,
    );
    expect(find.text('stopped early'), findsOneWidget);
    expect(find.text('stopped early (3)'), findsOneWidget);
    await tester.tap(find.text('Three times'));
    await tester.pumpAndSettle();
    expect(find.text('right 2 of 3 times'), findsOneWidget);
    expect(find.text('right 1 of 3 times'), findsOneWidget);
    for (final part in [
      'whether it saved the value, which you must judge; when it read memory; what it would reply',
      'something that this app has no words for.',
      '0.7 s later',
      'also saved 1 other value',
    ]) {
      expect(find.textContaining(part), findsOneWidget, reason: part);
    }
    expect(find.textContaining('could not be used'), findsNothing);
    await tester.ensureVisible(find.text('Not to the end'));
    await tester.tap(find.text('Not to the end'));
    await tester.pumpAndSettle();
    expect(find.textContaining('does not count, because'), findsWidgets);
  });

  testWidgets('it all goes by keyboard in the smallest window, with long '
      'texts, in the dark', (tester) async {
    final long = 'a very long text about the housing ' * 40;
    final relay = await open(
      tester,
      openedComparison(
        {
          long: [
            ['to review'],
            ['to review'],
          ],
        },
        sides: [side('@${'/long' * 50}'), side('@.')],
      ),
      size: const Size(720, 600),
      brightness: Brightness.dark,
      before: (relay) {
        for (final found in relay.found.values) {
          found.single['question']['text'] = long;
          found.single['given'] = [
            {'key': long, 'content': long, 'projectId': 'gone'},
          ];
          found.single['reply'] = long;
        }
      },
    );
    Future<void> key(Finder there) async {
      await tabTo(tester, there);
      await tester.pump(const Duration(milliseconds: 500));
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
    }

    // What is judged can be read to its end.
    await tabTo(tester, button('Wrong'));
    final view = tester.state<ScrollableState>(
      find
          .byWidgetPredicate(
            (widget) =>
                widget is Scrollable &&
                widget.axisDirection == AxisDirection.down,
          )
          .first,
    );
    for (var i = 0; i < 40; i++) {
      await tester.sendKeyEvent(LogicalKeyboardKey.pageDown);
      await tester.pumpAndSettle();
    }
    expect(view.position.pixels, view.position.maxScrollExtent);
    expect(view.position.pixels, greaterThan(0));
    await tester.sendKeyDownEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    await tester.pump(const Duration(seconds: 1));
    await tester.sendKeyRepeatEvent(LogicalKeyboardKey.enter);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(relay.sent, hasLength(1), reason: 'a held key judges one');
    await key(button('Wrong'));
    expect(relay.sent, hasLength(2));
    expect(find.textContaining('Totals'), findsOneWidget);
    await key(
      find.ancestor(of: find.text(long), matching: find.byType(InkWell)),
    );
    await key(button('It is right').first);
    expect(relay.sent, hasLength(3));
    await key(button('Score again'));
    expect(relay.sent, hasLength(4));
    await key(
      find.ancestor(
        of: find.byTooltip('Back'),
        matching: find.byType(IconButton),
      ),
    );
    expect(find.text('Test cases'), findsOneWidget);
  });

  test('the sentence on what differs says only what can be known', () {
    String sentence(Json change, [int sides = 2]) {
      final view = openedComparison(
        {},
        sides: [for (var i = 0; i < sides; i++) side('$i@.')],
      )..addAll(change);
      final said = whatDiffers(Compared(view));
      return '${said.strong} ${said.text}';
    }

    expect(sentence({}), endsWith('comes from it. No real model ran.'));
    expect(
      sentence({'permission': <String, dynamic>{}}),
      endsWith('comes from it.'),
    );
    expect(
      sentence({'chance': true, 'cause': null}),
      allOf(startsWith('A difference here can be chance.'), contains(':3')),
    );
    expect(
      sentence({
        'differs': <String>['rest'],
        'cause': null,
      }),
      'Nobody can tell what helped. What differs: memory’s other code (rest).',
    );
    expect(sentence({'differs': <String>[]}), contains('the same version'));
    expect(sentence({}, 1), contains('nothing to compare'));
  });
}
