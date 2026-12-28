import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/evaluation/compared.dart';
import 'package:relay_flutter/evaluation/comparison_permission.dart';
import 'package:relay_flutter/relay_api.dart';

import 'support/invented_cases.dart';

const _sends = ['What was said in the chats.', 'Your memories of a project.'];

Json _waiting() =>
    openedComparison(
        {
          'Which paint?': [
            ['waiting'],
            ['waiting'],
          ],
        },
        kind: 'manager',
        status: 'running',
        sides: [
          for (final build in ['.', '../quick'])
            {
              ...side(
                'deepseek-flash:3@$build',
                model: 'deepseek-flash',
                times: 3,
              ),
              'provider': 'deepseek',
            },
        ],
      )
      ..['permission'] = <String, dynamic>{
        'provider': 'DeepSeek',
        'models': ['deepseek-flash'],
        'cases': 3,
        'sends': _sends,
        'state': 'waiting',
        'ended': null,
        'allowed': null,
        'spentUsd': 0,
      };

void main() {
  const send = 'Send 3 test cases to DeepSeek, for at most \$0.50';

  Future<InventedCases> open(
    WidgetTester tester, {
    Size size = const Size(1280, 1400),
    List<String> sends = _sends,
  }) async {
    final view = _waiting();
    view['permission']['sends'] = sends;
    final relay = InventedCases()
      ..comparisons = [
        {...view, 'cases': 1},
      ]
      ..compared['compared'] = view;
    await relay.open(tester, size: size);
    await tester.tap(find.text('Comparisons  1'));
    await tester.pumpAndSettle();
    await tester.tap(find.byIcon(Icons.chevron_right));
    await tester.pumpAndSettle();
    return relay;
  }

  Future<void> limit(WidgetTester tester, String text) async {
    await tester.enterText(find.byType(TextField), text);
    await tester.pump();
  }

  Future<void> readAgain(WidgetTester tester) async {
    await tester.pump(const Duration(seconds: 6));
    await tester.pumpAndSettle();
  }

  bool enabled(WidgetTester tester, String label) =>
      tester.widget<ButtonStyleButton>(button(label)).enabled;

  Finder said(String text) => find.textContaining(text, findRichText: true);

  testWidgets('before it is allowed, all that would leave is there to read, '
      'and only a limit that is typed makes the button work', (tester) async {
    final relay = await open(tester);
    expect(said('Nothing has left this computer yet.'), findsOneWidget);
    expect(find.text('DeepSeek, for the model deepseek-flash'), findsOneWidget);
    expect(find.text('3 test cases'), findsOneWidget);
    expect(find.text('tries each test case 3 times'), findsNWidgets(2));
    for (final line in _sends) {
      expect(find.text(line), findsOneWidget);
    }
    expect(
      tester.widget<TextField>(find.byType(TextField)).controller!.text,
      isEmpty,
    );
    expect(enabled(tester, 'Type a limit first'), isFalse);
    for (final none in ['0', '0.00', '-1', 'a', '1,000', '1,000,000']) {
      await limit(tester, none);
      expect(
        enabled(tester, 'Type dollars and cents only'),
        isFalse,
        reason: none,
      );
    }
    await limit(tester, '0,05');
    expect(find.textContaining(r'at most $0.05'), findsOneWidget);
    await limit(tester, '0.5');
    expect(enabled(tester, send), isTrue);
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(relay.sent, isEmpty, reason: 'Enter in the field is no press');
  });

  for (final (how, press) in <(String, Future<void> Function(WidgetTester))>[
    (
      'mouse',
      (tester) async {
        // Both before the screen can show that the first one counted.
        final at = tester.getCenter(button(send));
        await tester.tapAt(at);
        await tester.tapAt(at);
        await tester.pump();
        await tester.tapAt(at);
      },
    ),
    (
      'keyboard',
      (tester) async {
        await tabTo(tester, button(send));
        await tester.sendKeyDownEvent(LogicalKeyboardKey.enter);
        await tester.sendKeyRepeatEvent(LogicalKeyboardKey.enter);
        await tester.pump();
        await tester.sendKeyRepeatEvent(LogicalKeyboardKey.enter);
        await tester.sendKeyUpEvent(LogicalKeyboardKey.enter);
        await tester.sendKeyEvent(LogicalKeyboardKey.enter);
        await tester.sendKeyEvent(LogicalKeyboardKey.space);
      },
    ),
  ]) {
    testWidgets('pressed twice by $how it is allowed once', (tester) async {
      final relay = await open(tester);
      relay.hold = Completer();
      await limit(tester, '0.5');
      await press(tester);
      await tester.pump();
      expect(enabled(tester, 'Asking Relay…'), isFalse);
      expect(relay.sent.single.$1, 'POST /api/comparisons/compared/allow');
      expect(relay.sent.single.$2, {
        'provider': 'deepseek',
        'cases': 3,
        'maxUsd': 0.5,
      });
      relay.hold!.complete();
      await tester.pumpAndSettle();
      expect(relay.sent, hasLength(1));
      expect(said(r'You allowed it.'), findsOneWidget);
      expect(said(r'sent yet. At most $0.50 may be spent.'), findsOneWidget);
      expect(find.byType(TextField), findsNothing);
    });
  }

  testWidgets('what is out of date is not allowed: something else would be '
      'sent, it has ended, or Relay does not answer', (tester) async {
    final relay = await open(tester);
    await limit(tester, '0.5');
    relay.compared['compared']!['permission']['cases'] = 2;
    await tester.tap(button(send));
    await tester.pumpAndSettle();
    expect(relay.sent, isEmpty);
    expect(said('What would be sent has changed,'), findsOneWidget);
    relay.compared['compared']!['permission']['models'] = ['deepseek-pro'];
    await limit(tester, '0.5');
    await readAgain(tester);
    // So the second press of two does not allow what nobody has read.
    expect(enabled(tester, 'Type a limit first'), isFalse);
    await limit(tester, '0.5');
    const two = 'Send 2 test cases to DeepSeek, for at most \$0.50';

    relay.down = true;
    await tester.tap(button(two));
    await tester.pumpAndSettle();
    expect(said('This press allowed nothing.'), findsOneWidget);
    expect(enabled(tester, 'Relay must answer first'), isFalse);
    relay.down = false;
    await readAgain(tester);
    expect(enabled(tester, two), isTrue);

    relay.compared['compared']!['permission']['state'] = 'ended';
    await tester.tap(button(two));
    await tester.pumpAndSettle();
    expect(relay.sent, isEmpty);
    expect(said('has changed since'), findsOneWidget);
    expect(said('Nobody allowed it,'), findsOneWidget);
    expect(find.byType(TextField), findsNothing);
  });

  testWidgets('after the screen is left nothing is allowed any more', (
    tester,
  ) async {
    final relay = await open(tester);
    await limit(tester, '0.5');
    relay.holdsReads = Completer();
    await tester.tap(button(send));
    await tester.pump();
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pump();
    relay.holdsReads!.complete();
    await tester.pumpAndSettle();
    expect(find.byType(TextField), findsNothing);
    expect(relay.sent, isEmpty);
  });

  testWidgets('after no answer Relay first says whether the press counted', (
    tester,
  ) async {
    final relay = await open(tester);
    await limit(tester, '0.5');
    relay.dropsChanges = true;
    relay.hold = Completer();
    await tester.tap(button(send));
    await tester.pump();
    relay.down = true;
    relay.hold!.complete();
    await tester.pumpAndSettle();
    expect(said('not known yet whether it is allowed'), findsOneWidget);
    expect(enabled(tester, 'Relay must answer first'), isFalse);
    relay
      ..down = false
      ..hold = null;
    await readAgain(tester);
    expect(said('It is not allowed so far.'), findsOneWidget);
    expect(
      said(
        r'Your last press, with the limit of $0.50, can still arrive. If it arrives before your next one, that limit holds.',
      ),
      findsOneWidget,
    );
    expect(relay.sent, hasLength(1), reason: 'nothing is sent by itself');

    relay
      ..dropsChanges = false
      ..losesAnswers = true;
    await tester.tap(button(send));
    await tester.pumpAndSettle();
    expect(said('You allowed it.'), findsOneWidget);
    expect(said('not known yet'), findsNothing);
    expect(relay.sent, hasLength(2));
  });

  Future<InventedCases> allowed(WidgetTester tester) async {
    final relay = await open(tester);
    expect(button('Stop'), findsNothing, reason: 'it only waits');
    await limit(tester, '0.5');
    await tester.tap(button(send));
    await tester.pumpAndSettle();
    return relay..sent.clear();
  }

  testWidgets('one that was allowed is stopped once by two presses', (
    tester,
  ) async {
    final relay = await allowed(tester);
    relay.hold = Completer();
    await tester.tap(button('Stop'));
    await tester.tap(button('Stop'));
    await tester.pump();
    expect(enabled(tester, 'Stop'), isFalse);
    relay.hold!.complete();
    await tester.pumpAndSettle();
    expect(relay.sent.single.$1, 'POST /api/comparisons/compared/end');
    expect(said('It is stopped, and sends nothing more.'), findsOneWidget);
    expect(find.text('Stopped'), findsOneWidget);
    expect(button('Stop'), findsNothing);
  });

  testWidgets('a stop of one that has just ended by itself says so', (
    tester,
  ) async {
    final relay = await allowed(tester);
    relay.compared['compared']!
      ..['status'] = 'done'
      ..['permission']['state'] = 'ended'
      ..['permission']['ended'] = 'over';
    await tester.tap(button('Stop'));
    await tester.pumpAndSettle();
    expect(said('It had already finished.'), findsOneWidget);
    expect(said('It is stopped'), findsNothing);
  });

  testWidgets('after a stop without an answer it shows whether it still runs', (
    tester,
  ) async {
    final relay = await allowed(tester);
    // The press does not reach Relay, and then only its answer is lost.
    relay.dropsChanges = true;
    await tester.tap(button('Stop'));
    await tester.pumpAndSettle();
    expect(said('It may still run.'), findsOneWidget);
    expect(enabled(tester, 'Stop'), isTrue);

    // Meanwhile a result comes that a person has to judge.
    relay.dropsChanges = false;
    final view = relay.compared['compared']!
      ..['cases'] = openedComparison({
        'Which paint?': [
          ['to review'],
          ['right'],
        ],
      })['cases']
      ..['unjudged'] = 1;
    for (final tried in view['cases'][0]['sides'] as List) {
      relay.found[tried['attempt'] as String] = [foundFor('check 0', 'Red.')];
    }
    await readAgain(tester);
    expect(find.text('Please judge: 1 of 1'), findsOneWidget);
    expect(said('It may still run.'), findsOneWidget);
    await tester.tap(button('Right'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Please judge'), findsNothing);
    expect(said('It may still run.'), findsOneWidget);

    relay.losesAnswers = true;
    await tester.tap(button('Stop'));
    await tester.pumpAndSettle();
    expect(find.text('Stopped'), findsOneWidget);
    expect(button('Stop'), findsNothing);
    expect(said('It may still run.'), findsNothing);
  });

  testWidgets('a change is told while nothing is pressed, and what was said of '
      'the wait goes when it is allowed after all', (tester) async {
    final relay = await open(tester);
    final asked = relay.compared['compared']!['permission'] as Json;
    await limit(tester, '0.5');
    asked['cases'] = 2;
    await readAgain(tester);
    expect(said('What would be sent has changed,'), findsOneWidget);
    expect(enabled(tester, 'Type a limit first'), isFalse);
    asked.addAll({
      'state': 'given',
      'allowed': {'cases': 2, 'maxUsd': 1, 'used': 0},
    });
    await readAgain(tester);
    expect(said('What would be sent has changed,'), findsNothing);
    expect(said('You allowed it.'), findsOneWidget);
  });

  testWidgets('a press that arrives after its time is told as allowed', (
    tester,
  ) async {
    final relay = await open(tester);
    await limit(tester, '0.5');
    relay.dropsChanges = true;
    await tester.tap(button(send));
    await tester.pumpAndSettle();
    expect(said('It is not allowed so far.'), findsOneWidget);
    relay.compared['compared']!['permission'].addAll({
      'state': 'given',
      'allowed': {'cases': 3, 'maxUsd': 0.5, 'used': 0},
    });
    await readAgain(tester);
    expect(said('It is not allowed so far.'), findsNothing);
    expect(said('You allowed it.'), findsOneWidget);
  });

  testWidgets('a refusal is shown, and what then holds', (tester) async {
    final relay = await open(tester);
    await limit(tester, '0.5');
    relay.hold = Completer();
    await tester.tap(button(send));
    await tester.pump();
    // Another window was a moment faster.
    relay.compared['compared']!['permission']
      ..['state'] = 'given'
      ..['allowed'] = {'cases': 3, 'maxUsd': 2, 'used': 1};
    relay.hold!.complete();
    await tester.pumpAndSettle();
    expect(said('This comparison does not wait.'), findsOneWidget);
    expect(said(r'of at most $2.00, on 1 of 3'), findsOneWidget);
  });

  testWidgets('it can be read and allowed by keyboard in the smallest window', (
    tester,
  ) async {
    final relay = await open(
      tester,
      size: const Size(720, 600),
      sends: [for (var i = 0; i < 9; i++) 'What you said in a chat $i. ' * 12],
    );
    final at = tester
        .state<ScrollableState>(
          find
              .byWidgetPredicate(
                (widget) =>
                    widget is Scrollable &&
                    widget.axisDirection == AxisDirection.down,
              )
              .first,
        )
        .position;
    await tester.sendKeyEvent(LogicalKeyboardKey.pageDown);
    await tester.pumpAndSettle();
    expect(at.pixels, inExclusiveRange(0, 600), reason: 'no line is skipped');
    await tabTo(tester, find.byType(TextField));
    tester.testTextInput.enterText('2');
    await tester.pump();
    await tester.sendKeyEvent(LogicalKeyboardKey.tab);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(relay.sent.single.$2!['maxUsd'], 2);
  });

  testWidgets('each reason why it ended is told, also one that the screen '
      'does not know', (tester) async {
    final asked = _waiting()['permission'] as Json;
    for (final (why, words) in [
      ('limit', 'start a new comparison with a higher limit'),
      ('refused', 'could not reach the provider'),
      ('forgotten', 'something was forgotten'),
      ('restart', 'Relay was started again'),
      ('over', 'ended with the comparison'),
      ('unlisted', 'not on the list of what may leave'),
      ('idle', 'for 20 minutes'),
      ('invented', 'The permission holds no more.'),
      (null, 'Nobody allowed it, so nothing was sent.'),
    ]) {
      await tester.pumpWidget(
        MaterialApp(
          home: PermissionLine(
            Compared({
              'permission': {
                ...asked,
                'state': 'ended',
                'ended': why,
                'spentUsd': 0.01234,
                if (why != null)
                  'allowed': {'cases': 3, 'maxUsd': 0.5, 'used': 2},
              },
            }),
          ),
        ),
      );
      expect(said(words), findsOneWidget, reason: '$why');
      expect(
        said(r'spent $0.0123 of at most'),
        why == null ? findsNothing : findsOneWidget,
      );
    }
  });
}
