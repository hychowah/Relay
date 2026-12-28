import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/evaluation/case_story.dart';
import 'package:relay_flutter/evaluation/seen_case.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/evaluation/test_cases.dart';

import 'support/invented_cases.dart';

void main() {
  /// Relay with the test cases `one` and `two`, of which `one` is open.
  Future<InventedCases> review(
    WidgetTester tester, {
    Size size = const Size(1280, 1500),
    Brightness brightness = Brightness.light,
    void Function(InventedCases relay)? before,
  }) async {
    final relay = InventedCases()
      ..cases = [testCase('one'), testCase('two')]
      ..opened['one'] = openedCase('one')
      ..opened['two'] = openedCase('two');
    before?.call(relay);
    await relay.open(tester, size: size, brightness: brightness);
    await tester.tap(find.text('one'));
    await tester.pumpAndSettle();
    // A press counts only then.
    await tester.pump(const Duration(milliseconds: 400));
    return relay;
  }

  /// Lets the screen read again.
  Future<void> readAgain(WidgetTester tester) async {
    await tester.pump(const Duration(seconds: 6));
    await tester.pumpAndSettle();
  }

  Finder field(String label) => find.descendant(
    of: find.bySemanticsLabel(RegExp('^${RegExp.escape(label)}')).first,
    matching: find.byType(EditableText),
  );

  Future<void> editFirst(WidgetTester tester) async {
    await tester.tap(find.byTooltip('Edit').first);
    await tester.pumpAndSettle();
  }

  bool enabled(WidgetTester tester, String label) =>
      tester.widget<ButtonStyleButton>(button(label)).enabled;

  testWidgets('a test case tells what went wrong and each step with its time, '
      'and what can be tried again', (tester) async {
    final relay = await review(tester);
    expect(
      find.textContaining(
        'If “20 mm” is right, Relay saved it 2 seconds after it chose',
        findRichText: true,
      ),
      findsOneWidget,
    );
    final said = find.text('“Use 20 mm for the prototype only.”').first;
    final line = find.text('Nothing saved below this line could be used');
    final late = find.text('Saved 2 seconds too late');
    double top(Finder of) => tester.getTopLeft(of).dy;
    expect(top(said), lessThan(top(find.text('housing, in Hand: 18 mm'))));
    expect(top(line), lessThan(top(late)));
    expect(
      find.text(
        'Not ready: a reply used an app or a screenshot, and that cannot be '
        'repeated; something from that time is missing.',
      ),
      findsOneWidget,
      reason: 'also a word that the screen does not know',
    );
    expect(find.textContaining('left out'), findsNothing);
    await tester.tap(find.text('Show all'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Found, but left out: cover'), findsOneWidget);
    await tester.tap(find.text('Open chat'));
    await tester.pumpAndSettle();
    expect(relay.chats, ['print']);
    expect(find.byType(TestCasesDialog), findsNothing);
  });

  testWidgets('a tick is saved at once, and only then a case can be '
      'confirmed, after which the next one opens', (tester) async {
    final relay = await review(tester);
    expect(enabled(tester, 'Confirm'), isFalse);
    expect(find.text('Tick a correct answer first'), findsOneWidget);
    await tester.tap(find.byType(Checkbox).first);
    await tester.pumpAndSettle();
    final (path, body) = relay.sent.single;
    expect(path, 'PUT /api/cases/one/checks');
    expect(body!['version'], '1');
    expect(
      [for (final check in body['checks'] as List) check['verified']],
      [true, false],
    );
    await tester.tap(button('Confirm'));
    await tester.pumpAndSettle();
    expect(relay.sent.last.$1, 'POST /api/cases/one/review');
    expect(relay.sent.last.$2, {'version': '2', 'decision': 'confirm'});
    expect(find.textContaining('Confirmed. Comparisons use'), findsOneWidget);
    expect(enabled(tester, 'Confirm'), isFalse, reason: 'this is the next one');
    await tester.pump(const Duration(milliseconds: 400));
    await tester.tap(button('Dismiss'));
    await tester.pumpAndSettle();
    expect(relay.sent.last.$1, 'POST /api/cases/two/review');
    expect(find.text('Nothing to review'), findsOneWidget);
    expect(find.textContaining('Dismissed. That test'), findsOneWidget);
  });

  testWidgets('the second press of two does not decide about the next test', (
    tester,
  ) async {
    for (final decide in ['Dismiss', 'Decide later']) {
      final relay = await review(tester);
      await tester.tap(button(decide));
      for (var frame = 0; frame < 5; frame++) {
        await tester.pump(const Duration(milliseconds: 50));
      }
      expect(find.textContaining('That test'), findsOneWidget);
      await tester.tap(button(decide));
      await tester.pumpAndSettle();
      expect(relay.sent.single.$1, 'POST /api/cases/one/review');
      expect(relay.opened['two']!['status'], 'candidate');
      await tester.pump(const Duration(milliseconds: 400));
      await tester.tap(button(decide));
      await tester.pumpAndSettle();
      expect(relay.sent, hasLength(2));
      await tester.pumpWidget(const SizedBox());
    }
  });

  testWidgets('the chat opens once and closes only this window', (
    tester,
  ) async {
    final relay = await review(tester);
    relay.holdsChat = Completer();
    await tester.tap(button('Open chat'));
    await tester.tap(button('Open chat'));
    await tester.pump();
    await tester.tap(button('Open chat'));
    await tester.pump();
    expect(relay.chats, ['print']);
    relay.holdsChat!.complete();
    await tester.pumpAndSettle();
    expect(find.byType(TestCasesDialog), findsNothing);
    expect(find.text('Open'), findsOneWidget, reason: 'the app is there');

    // It comes while the window closes.
    final slow = InventedCases()
      ..cases = [testCase('one')]
      ..opened['one'] = openedCase('one')
      ..holdsChat = Completer();
    await slow.open(tester);
    await tester.tap(find.text('one'));
    await tester.pumpAndSettle();
    await tester.tap(button('Open chat'));
    await tester.pump();
    await tester.tap(find.byTooltip('Close'));
    await tester.pump(const Duration(milliseconds: 20));
    expect(find.byType(TestCasesDialog), findsOneWidget);
    slow.holdsChat!.complete();
    await tester.pumpAndSettle();
    expect(find.byType(TestCasesDialog), findsNothing);
    expect(find.text('Open'), findsOneWidget, reason: 'the app is there');
  });

  testWidgets('a chat that opens slowly does not take away what was typed '
      'meanwhile', (tester) async {
    final relay = await review(tester);
    relay.holdsChat = Completer();
    await tester.tap(button('Open chat'));
    await tester.pump();
    await editFirst(tester);
    await tester.enterText(field('Right answer'), '21 mm');
    relay.holdsChat!.complete();
    await tester.pumpAndSettle();
    expect(find.text('21 mm'), findsOneWidget, reason: 'It asks first');
    await tester.tap(find.text('Give it up'));
    await tester.pumpAndSettle();
    expect(find.byType(TestCasesDialog), findsNothing);
  });

  testWidgets('a question that was removed elsewhere stays in the form only '
      'while its values can be shown', (tester) async {
    final relay = await review(tester);
    await editFirst(tester);
    await tester.enterText(field('Question'), 'Mine');
    relay.editChecks('one', (checks) => [checks.last]);
    await readAgain(tester);
    expect(find.text('Mine'), findsOneWidget);
    expect(find.text('20 mm'), findsOneWidget);
    relay.editChecks('one', (checks) => []);
    (relay.opened['one']!['values'] as List).removeWhere(
      (value) => value['versionId'] == 'new',
    );
    await readAgain(tester);
    expect(find.text('Mine'), findsNothing);
    expect(find.text('20 mm'), findsNothing);
    expect(find.textContaining('What you typed is not saved'), findsOneWidget);
  });

  testWidgets('a text that a person wrote leaves the form with its question, '
      'since nobody can tell whether it is forgotten', (tester) async {
    final relay = await review(
      tester,
      before: (relay) => relay.editChecks(
        'one',
        (checks) => [
          {
            ...checks.first,
            'forbids': [
              {
                'projectId': 'hand',
                'key': 'housing',
                'content': '19 mm',
                'appliesTo': '',
              },
            ],
          },
          checks.last,
        ],
      ),
    );
    await editFirst(tester);
    // Another part of it changes, so that the text is still there.
    relay.editChecks(
      'one',
      (checks) => [
        {...checks.first, 'verified': true},
        checks.last,
      ],
    );
    await readAgain(tester);
    expect(find.text('19 mm'), findsOneWidget);
    relay.editChecks('one', (checks) => [checks.last]);
    await readAgain(tester);
    expect(find.text('19 mm'), findsNothing);
    expect(find.text('Edit this question'), findsNothing);
    expect(find.textContaining('What you typed'), findsNothing);
  });

  testWidgets('a case that was decided stays open for another decision', (
    tester,
  ) async {
    final relay = await review(
      tester,
      before: (relay) {
        final data = relay.opened['one'] = openedCase(
          'one',
          status: 'deferred',
        );
        for (final check in data['expected']['data']['checks'] as List) {
          check['verified'] = true;
        }
      },
    );
    relay.opened['one']!['status'] = 'confirmed';
    await readAgain(tester);
    await tester.tap(button('Hold back'));
    await tester.pumpAndSettle();
    expect(find.text('Held back'), findsOneWidget);
    expect(enabled(tester, 'Hold back'), isFalse);
    expect(enabled(tester, 'Confirm'), isTrue);
    await tester.tap(find.byTooltip('More decisions'));
    await tester.pumpAndSettle();
    await tester.tap(find.textContaining('Withdraw'));
    await tester.pumpAndSettle();
    expect(relay.sent.last.$2!['decision'], 'withdraw');
    expect(find.text('Withdrawn'), findsOneWidget);
  });

  testWidgets('an edit keeps what was not changed tied to memory, and a new '
      'question needs an answer', (tester) async {
    final relay = await review(tester);
    await editFirst(tester);
    await tester.enterText(field('Wrong answer 1'), '19 mm');
    await tester.tap(button('Save'));
    await tester.pumpAndSettle();
    final first = (relay.sent.single.$2!['checks'] as List).first as Json;
    expect(first['question'], {'messageId': 'question'});
    expect(first['expects'], {'versionId': 'new'});
    expect(first['verified'], isTrue);
    expect(first['forbids'], [
      {
        'projectId': 'hand',
        'key': 'housing',
        'content': '19 mm',
        'appliesTo': '',
      },
    ]);

    await tester.tap(find.text('Add a question'));
    await tester.pumpAndSettle();
    await tester.enterText(field('Question'), 'Which cover?');
    await tester.tap(button('Save'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Write the right answer'), findsOneWidget);
    expect(relay.sent, hasLength(1));
    await tester.enterText(field('Right answer'), '3 mm');
    await tester.enterText(field('What it is about'), 'cover');
    await tester.tap(button('Save'));
    await tester.pumpAndSettle();
    final added = (relay.sent.last.$2!['checks'] as List).last as Json;
    expect(
      [added['role'], added['question'], added['expects'], added['source']],
      [
        'control',
        {'text': 'Which cover?', 'projectId': 'hand'},
        {
          'projectId': 'hand',
          'key': 'cover',
          'content': '3 mm',
          'appliesTo': '',
        },
        null,
      ],
    );
    expect(find.text('Which cover?'), findsOneWidget);
  });

  testWidgets('an edit of a test that was changed elsewhere is not saved, and '
      'its text stays', (tester) async {
    final relay = await review(tester);
    await editFirst(tester);
    await tester.enterText(field('Right answer'), '21 mm');
    void elsewhere() => relay.editChecks(
      'one',
      (checks) => [
        for (final check in checks) {...check, 'verified': true},
      ],
    );
    // Not seen yet when it is saved.
    elsewhere();
    await tester.tap(button('Save'));
    await tester.pumpAndSettle();
    expect(find.textContaining('your edit is not saved'), findsOneWidget);
    expect(find.text('21 mm'), findsOneWidget);
    expect(enabled(tester, 'Save'), isFalse);

    await tester.tap(button('Close'));
    await tester.pumpAndSettle();
    expect(find.text('21 mm'), findsOneWidget, reason: 'It asks first');
    await tester.tap(find.text('Give it up'));
    await tester.pumpAndSettle();
    expect(find.text('21 mm'), findsNothing);
    expect(find.textContaining('changed elsewhere'), findsOneWidget);

    // Seen while the user types.
    await editFirst(tester);
    await tester.enterText(field('Right answer'), '22 mm');
    elsewhere();
    await readAgain(tester);
    expect(find.textContaining('your edit is not saved'), findsOneWidget);
    expect(find.text('22 mm'), findsOneWidget);
    expect(relay.sent, hasLength(1));
  });

  testWidgets('a decision that was made elsewhere a moment ago is told and '
      'stays', (tester) async {
    final relay = await review(tester);
    relay.opened['one']!['status'] = 'dismissed';
    await tester.tap(button('Decide later'));
    await tester.pumpAndSettle();
    expect(relay.sent, isEmpty);
    expect(find.textContaining('did not count'), findsOneWidget);
    expect(find.text('Dismissed'), findsOneWidget);
  });

  testWidgets('only the open test is read again, and what was read before a '
      'change does not take it back', (tester) async {
    final relay = await review(tester);
    final read = relay.casesRead;
    await readAgain(tester);
    expect(relay.casesRead, read);
    relay.hold = Completer();
    await tester.tap(find.byType(Checkbox).first);
    await tester.pump(const Duration(seconds: 6));
    expect(enabled(tester, 'Dismiss'), isFalse);
    relay.hold!.complete();
    await tester.pumpAndSettle();
    expect(tester.widget<Checkbox>(find.byType(Checkbox).first).value, isTrue);
    expect(relay.sent, hasLength(1));

    // A read under way comes back with what was there before the click, and
    // then one fails.
    bool ticked() =>
        tester.widget<Checkbox>(find.byType(Checkbox).first).value!;
    relay.hold = null;
    for (final fails in [false, true]) {
      final before = ticked(), slow = relay.holdsReads = Completer();
      await tester.pump(const Duration(seconds: 5));
      relay.holdsReads = null;
      await tester.tap(find.byType(Checkbox).first);
      await tester.pump();
      await tester.pump();
      expect(ticked(), !before);
      fails ? slow.completeError('lost') : slow.complete();
      await tester.pump();
      await tester.pump();
      expect(ticked(), !before);
      expect(find.textContaining('did not answer'), findsNothing);
    }
    await tester.tap(find.byTooltip('Back'));
    await tester.pumpAndSettle();
    expect(relay.casesRead, read + 1);
  });

  testWidgets('a click on a test that was changed elsewhere is told not to '
      'count', (tester) async {
    final relay = await review(tester);
    relay.editChecks('one', (checks) => [checks.first]);
    await tester.tap(find.byType(Checkbox).last);
    await tester.pumpAndSettle();
    expect(
      find.textContaining('your last click did not count'),
      findsOneWidget,
    );
    expect(find.byType(Checkbox), findsOneWidget);
    expect(tester.widget<Checkbox>(find.byType(Checkbox)).value, isFalse);
  });

  testWidgets('what is forgotten closes the form, what is in Trash comes back '
      'with the typed text, and a deleted test shows nothing', (tester) async {
    final relay = await review(tester);
    await editFirst(tester);
    await tester.enterText(field('Right answer'), '21 mm');
    final whole = relay.opened['one']!;
    relay.opened['one'] = {
      for (final key in ['id', 'chatId', 'status', 'createdAt'])
        key: whole[key],
      'unavailable': 'trash',
    };
    await readAgain(tester);
    expect(find.text('This test cannot be used now'), findsOneWidget);
    expect(find.textContaining('21 mm'), findsNothing);
    expect(find.textContaining('Which housing'), findsNothing);
    expect(find.textContaining('It comes back'), findsOneWidget);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(find.text('Keep it'), findsOneWidget, reason: 'It asks first');
    await tester.tap(find.text('Keep it'));
    relay.opened['one'] = whole;
    await readAgain(tester);
    expect(find.text('21 mm'), findsOneWidget);

    (whole['values'] as List).removeAt(1);
    whole['messages'] = [
      {'id': 'said', 'unavailable': 'forgotten'},
    ];
    for (final report in whole['reports'] as List) {
      report['note'] = null;
    }
    relay.editChecks('one', (checks) => checks);
    await readAgain(tester);
    expect(find.text('21 mm'), findsNothing);
    expect(find.textContaining('can no longer be shown'), findsOneWidget);
    expect(find.textContaining('20 mm', findRichText: true), findsNothing);
    expect(find.text('You have forgotten this.'), findsWidgets);

    await tester.tap(find.text('Add a question'));
    await tester.pumpAndSettle();
    await tester.enterText(field('Question'), 'Which cover, 3 mm?');
    relay.opened.remove('one');
    await readAgain(tester);
    await readAgain(tester);
    expect(find.text('This test is gone'), findsOneWidget);
    expect(find.textContaining('Your text was not saved'), findsOneWidget);
    expect(find.textContaining('mm'), findsNothing);
  });

  testWidgets('an answer that was lost on the way does not hide what was '
      'saved, nor say it when it was not', (tester) async {
    final relay = await review(tester);
    await editFirst(tester);
    await tester.enterText(field('Right answer'), '21 mm');
    relay.down = true;
    await tester.tap(button('Save'));
    await tester.pumpAndSettle();
    expect(find.textContaining('not known yet'), findsOneWidget);
    relay.down = false;
    await readAgain(tester);
    expect(find.textContaining('It was not saved'), findsOneWidget);
    expect(find.text('21 mm'), findsOneWidget);
    relay.losesAnswers = true;
    relay.hold = Completer();
    await tester.tap(button('Save'));
    await tester.pump();
    relay.down = true;
    relay.hold!.complete();
    await tester.pumpAndSettle();
    expect(
      tester.widget<EditableText>(field('Right answer')).readOnly,
      isTrue,
      reason: 'what is typed now would be lost',
    );
    relay.down = false;
    await readAgain(tester);
    expect(find.text('Edit this question'), findsNothing);
    expect(find.textContaining('changed elsewhere'), findsNothing);
    expect(find.textContaining('21 mm', findRichText: true), findsWidgets);
  });

  testWidgets('another message is chosen, reports are split off, and a second '
      'click deletes', (tester) async {
    final relay = await review(
      tester,
      before: (relay) => relay
        ..messages = [
          for (final (id, text) in [
            ('said', 'Use 20 mm for the prototype only.'),
            ('other', 'The cover is 3 mm.'),
          ])
            {
              'id': id,
              'text': text,
              'at': '2026-12-26T10:00:00.000Z',
              'chatId': 'bench',
            },
        ]
        ..opened['split'] = openedCase('split'),
    );
    await tester.tap(find.text('Choose another message'));
    await tester.pumpAndSettle();
    expect(find.text('Now'), findsOneWidget);
    await tester.enterText(find.byType(EditableText), 'cover');
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();
    expect(find.text('Now'), findsNothing);
    await tester.tap(find.textContaining('The cover is'));
    await tester.pumpAndSettle();
    expect(relay.sent.last.$1, 'PUT /api/cases/one/source');
    expect(relay.sent.last.$2, {'version': '1', 'messageId': 'other'});
    expect(find.text('Which message decided it?'), findsNothing);

    await tester.ensureVisible(find.text('Split into two tests'));
    await tester.tap(find.text('Split into two tests'));
    await tester.pumpAndSettle();
    expect(enabled(tester, 'Move to a new test'), isFalse);
    await tester.tap(find.byType(CheckboxListTile).last);
    await tester.pumpAndSettle();
    await tester.ensureVisible(button('Move to a new test'));
    await tester.tap(button('Move to a new test'));
    await tester.pumpAndSettle();
    expect(relay.sent.last.$2, {
      'reports': [2],
    });

    await tester.tap(find.byTooltip(RegExp('Delete this test')));
    await tester.pumpAndSettle();
    expect(relay.sent.last.$1, isNot(startsWith('DELETE')));
    await tester.pump(const Duration(milliseconds: 500));
    await tester.tap(find.text('Delete test'));
    await tester.pumpAndSettle();
    expect(relay.sent.last.$1, 'DELETE /api/cases/split');
    expect(find.textContaining('The test is deleted'), findsOneWidget);
  });

  testWidgets('all of it goes by keyboard in the smallest window, with the '
      'longest texts', (tester) async {
    final long = 'a very long text about the housing ' * 50;
    final relay = await review(
      tester,
      size: const Size(720, 600),
      before: (relay) {
        final data = relay.opened['one']!;
        data['question']['text'] = data['answer']['text'] = long;
        for (final value in data['values'] as List) {
          value['content'] = value['key'] = value['appliesTo'] = long;
        }
        for (final report in data['reports'] as List) {
          report['note'] = long;
        }
      },
    );
    Future<void> press(Finder there, [LogicalKeyboardKey? key]) async {
      await tabTo(tester, there);
      await tester.sendKeyEvent(key ?? LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
    }

    await press(find.byType(Checkbox).first, LogicalKeyboardKey.space);
    expect(relay.sent, hasLength(1));
    await press(
      find.ancestor(
        of: find.byTooltip('Edit').last,
        matching: find.byType(IconButton),
      ),
    );
    expect(find.text('Edit this question'), findsOneWidget);
    // The question has the focus.
    tester.testTextInput.enterText('Which one?');
    await tester.pumpAndSettle();
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(find.text('Which one?'), findsOneWidget);
    expect(FocusManager.instance.primaryFocus, isNotNull);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(find.text('Keep it'), findsNothing, reason: 'it had the keyboard');
    await press(button('Save'));
    expect(find.text('Which one?'), findsOneWidget);
    expect(relay.sent, hasLength(2));
    await press(button('Confirm'));
    expect(relay.sent.last.$1, 'POST /api/cases/one/review');
    expect(find.textContaining('Confirmed.'), findsOneWidget);
    await press(
      find.ancestor(
        of: find.byTooltip('Back'),
        matching: find.byType(IconButton),
      ),
    );
    expect(find.text('Test cases'), findsOneWidget);
    expect(
      FocusManager.instance.primaryFocus!.context!
          .findAncestorWidgetOfExactType<InkWell>(),
      isNotNull,
      reason: 'the keyboard is at the row that was opened',
    );
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(find.byType(TestCasesDialog), findsNothing);
  });

  testWidgets('the smaller steps go by keyboard too, in the dark', (
    tester,
  ) async {
    final relay = await review(
      tester,
      size: const Size(720, 600),
      brightness: Brightness.dark,
      before: (relay) => relay
        ..messages = [
          {
            'id': 'other',
            'text': 'The cover is 3 mm.',
            'at': '2026-12-26T10:00:00.000Z',
            'chatId': 'bench',
          },
        ]
        ..opened['split'] = openedCase('split'),
    );
    Finder icon(Pattern tip) => find.ancestor(
      of: find.byTooltip(tip),
      matching: find.byType(IconButton),
    );
    Future<void> press(Finder there, [LogicalKeyboardKey? key]) async {
      await tabTo(tester, there);
      await tester.sendKeyEvent(key ?? LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
    }

    await press(button('Tick all'));
    expect(relay.sent.last.$1, endsWith('/checks'));
    await press(button('Choose another message'));
    await press(find.widgetWithText(ListTile, '“The cover is 3 mm.”'));
    expect(relay.sent.last.$1, endsWith('/source'));
    await press(button('Add a question'));
    await press(find.byType(DropdownButtonFormField<String?>).first);
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(find.text('Arm'), findsOneWidget);
    await tester.sendKeyEvent(LogicalKeyboardKey.tab);
    await tester.pump();
    expect(
      FocusManager.instance.primaryFocus!.context!
          .findAncestorWidgetOfExactType<CheckboxListTile>(),
      isNotNull,
      reason: 'the keyboard goes on from the field',
    );
    await press(button('Close'));
    await press(button('Give it up'));
    await press(button('Split into two tests'));
    await press(find.byType(CheckboxListTile).last, LogicalKeyboardKey.space);
    await press(button('Move to a new test'));
    expect(relay.sent.last.$1, endsWith('/split'));
    await press(icon(RegExp('Delete this test')));
    await tester.pump(const Duration(milliseconds: 500));
    await press(button('Delete test'));
    expect(relay.sent.last.$1, 'DELETE /api/cases/split');
  });

  test('the sentence at the top says where the right value was', () {
    String? sentence(void Function(Json data) change) {
      final data = openedCase('one');
      change(data);
      final said = whatWentWrong(
        SeenCase(data, {'hand': 'Hand', 'arm': 'Arm'}),
      );
      return said == null ? null : '${said.strong} ${said.text}';
    }

    Json right(Json data) =>
        (data['values'] as List)[1] as Json
          ..['savedAt'] = '2026-12-27T10:00:01.000Z';
    expect(
      sentence((data) => right(data)['projectId'] = 'arm'),
      'In another project. If “20 mm” is right, Relay had it, but in Arm, and the question was in Hand.',
    );
    expect(
      sentence((data) => right(data)['projectId'] = 'deleted'),
      contains('but in another project'),
    );
    expect(sentence(right), startsWith('Not chosen.'));
    expect(
      sentence((data) {
        right(data);
        (data['inputs']['data']['reads'] as List).single['included'] = ['new'];
      }),
      startsWith('Given, but not used.'),
    );
    expect(
      sentence((data) {
        right(data)
          ..['projectId'] = null
          ..['botId'] = 'helper';
      }),
      startsWith('For another bot.'),
    );
    expect(
      sentence((data) => data['inputs']['data']['cutoff'] = null),
      startsWith('Relay cannot tell. It did not record'),
    );
    expect(
      sentence((data) => data['expected']['data']['checks'] = <Json>[]),
      startsWith('Relay found no right value. It proposes none'),
    );
    expect(
      sentence((data) => (data['values'] as List).removeAt(1)),
      isNull,
      reason: 'It is forgotten',
    );
  });
}
