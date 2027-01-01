import 'dart:async';
import 'dart:convert';

import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/relay_api.dart';

import 'support/fixture.dart';

void main() {
  WidgetController.hitTestWarningShouldBeFatal = true;

  const question = {
    'id': 'q',
    'role': 'user',
    'text': 'How deep is the desk?',
    'createdAt': '2026-12-09T08:00:00Z',
  };
  const reply = {
    'id': 'a',
    'role': 'assistant',
    'text': 'It is **80 cm** deep.',
    'createdAt': '2026-12-09T08:00:30Z',
  };
  Json page(String appId, [Json state = const {}]) => {
    'appContext': {
      'appId': appId,
      'surface': {'viewId': 'view', 'generation': 1, 'state': state},
    },
  };

  /// A chat whose one question ended as [run] says. No poll runs, so what a
  /// test sets stays.
  Future<Fixture> open(
    WidgetTester tester, {
    Json asked = question,
    List<Json> replies = const [reply],
    Json run = const {'status': 'completed'},
    Json model = const {'model': 'deepseek-flash', 'supportsImageInput': true},
    List<Json> rewrites = const [],
    Size size = const Size(1200, 800),
  }) async {
    final f = Fixture();
    f.w
      ..apps = [for (final app in apps) WorkspaceApp.fromJson(app)]
      ..conversationId = 'conversation'
      ..provider = model
      ..snapshot = ConversationSnapshot.fromJson({
        'messages': [asked, ...replies],
        'memoryRewrites': rewrites,
        'runs': [
          {'id': 'run', 'startedAt': '2026-12-09T08:00:00Z', ...run},
        ],
      });
    tester.view.physicalSize = size;
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      RelayApp(workspace: f.w, initialChatOpen: true, saveDraft: (_) async {}),
    );
    await tester.pumpAndSettle();
    return f;
  }

  VoidCallback? pressed(WidgetTester tester, Finder button) =>
      switch (tester.widget(button)) {
        final IconButton icon => icon.onPressed,
        final button => (button as ButtonStyleButton).onPressed,
      };
  Finder again([String tooltip = 'Ask again']) => find.ancestor(
    of: find.byTooltip(tooltip),
    matching: find.byType(IconButton),
  );

  testWidgets('Copy answer takes the answer as it was written, and says so', (
    tester,
  ) async {
    await open(
      tester,
      replies: [
        {...reply, 'id': 'first', 'text': 'Let me look.'},
        reply,
      ],
      rewrites: [
        {
          'proposalId': 'p',
          'runId': 'run',
          'owner': 'Shared',
          'key': 'depth',
          'before': '90 cm',
          'proposed': {'content': 'The desk is 80 cm.', 'words': 'the desk'},
        },
      ],
    );
    // A memory change to approve stands between the answer and its row, and is
    // no part of the answer.
    expect(
      tester.getRect(find.text('Update this memory?')).top,
      greaterThan(
        tester
            .getRect(find.textContaining('80 cm deep', findRichText: true))
            .bottom,
      ),
    );
    expect(
      tester.getRect(find.text('Approve')).bottom,
      lessThan(tester.getRect(find.byTooltip('Copy answer')).top),
    );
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
    await tester.tap(find.byTooltip('Copy answer'));
    await tester.pump();
    expect(copied, 'Let me look.\n\nIt is **80 cm** deep.');
    expect(find.byTooltip('Copied'), findsOneWidget);
    await tester.pump(const Duration(seconds: 2));
    expect(find.byTooltip('Copy answer'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('Ask again sends the question with its old screenshot, and '
      'leaves the draft alone', (tester) async {
    final f = await open(
      tester,
      asked: {...question, 'hasCapture': true, ...page('room-layout')},
    );
    f.service = (request) => request.url.path.endsWith('/q/capture')
        ? http.Response.bytes([1, 2, 3], 200)
        : null;
    await tester.enterText(
      find.byKey(const ValueKey('message-box')),
      'My next question',
    );
    await tester.tap(find.byTooltip('Ask again'));
    await tester.pumpAndSettle();
    expect(f.sentTo, '/api/conversations/conversation/messages');
    expect(f.sent!['text'], 'How deep is the desk?');
    expect(f.sent!['capture'], {
      'appId': 'room-layout',
      'png': base64Encode([1, 2, 3]),
    });
    expect(find.text('My next question'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('while an old screenshot loads no other message goes, and in '
      'another chat the question does not either', (tester) async {
    final f = await open(
      tester,
      asked: {...question, 'hasCapture': true, ...page('room-layout')},
    );
    final picture = Completer<http.Response>();
    f.service = (request) =>
        request.url.path.endsWith('/q/capture') ? picture.future : null;
    await tester.enterText(
      find.byKey(const ValueKey('message-box')),
      'My next question',
    );
    await tester.pump();
    final send = find.widgetWithIcon(IconButton, Icons.arrow_upward_rounded);
    expect(pressed(tester, send), isNotNull);
    await tester.tap(find.byTooltip('Ask again'));
    await tester.pump();
    expect(pressed(tester, again()), isNull);
    expect(pressed(tester, send), isNull);
    f.w.conversationId = 'another';
    picture.complete(http.Response.bytes([1, 2, 3], 200));
    await tester.pumpAndSettle();
    expect(f.sent, isNull);
    expect(pressed(tester, send), isNotNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('Ask again is off for a screenshot without its app, and names a '
      'model that takes no pictures', (tester) async {
    await open(tester, asked: {...question, 'hasCapture': true});
    expect(find.byTooltip('Ask again'), findsNothing);
    final off = find.byTooltip(
      'Relay did not save which app this screenshot is from. Take a new one '
      'to ask again.',
    );
    expect(off, findsOneWidget);
    expect(
      tester
          .widget<IconButton>(
            find.ancestor(of: off, matching: find.byType(IconButton)),
          )
          .onPressed,
      isNull,
    );
    await tester.pumpWidget(const SizedBox());

    final f = await open(
      tester,
      asked: {...question, 'hasCapture': true, ...page('room-layout')},
      model: {'model': 'deepseek-v4-pro'},
    );
    await tester.tap(find.byTooltip('Ask again'));
    await tester.pump();
    expect(f.sent, isNull);
    expect(
      find.text(
        'deepseek-v4-pro takes no pictures. Pick another model to ask this '
        'again.',
      ),
      findsOneWidget,
    );
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a screenshot that is gone shows why nothing was sent', (
    tester,
  ) async {
    final f = await open(
      tester,
      asked: {...question, 'hasCapture': true, ...page('room-layout')},
    );
    f.service = (request) =>
        request.url.path.endsWith('/capture') ? http.Response('{}', 404) : null;
    await tester.tap(find.byTooltip('Ask again'));
    await tester.pumpAndSettle();
    expect(f.sent, isNull);
    expect(find.text('The screenshot is no longer saved.'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  for (final (status, words) in [
    ('cancelled', 'You stopped this answer.'),
    ('interrupted', 'This answer was interrupted.'),
    ('failed', 'Room layout did not answer.'),
  ]) {
    testWidgets('an answer that ended as $status says so and tries again', (
      tester,
    ) async {
      final f = await open(
        tester,
        replies: [],
        run: {'status': status, 'error': 'Room layout did not answer.'},
      );
      expect(find.text(words), findsOneWidget);
      expect(
        find.text('Relay could not finish this answer'),
        status == 'failed' ? findsOneWidget : findsNothing,
      );
      expect(find.byTooltip('Copy answer'), findsNothing);
      await tester.tap(find.text('Try again'));
      await tester.pumpAndSettle();
      expect(f.sent!['text'], 'How deep is the desk?');
      await tester.pumpWidget(const SizedBox());
    });
  }

  testWidgets(
    'a stopped answer keeps its row, with one way to ask again, which '
    'waits for a running reply',
    (tester) async {
      final f = await open(tester, run: {'status': 'cancelled'});
      expect(find.byTooltip('Copy answer'), findsOneWidget);
      expect(again(), findsNothing);
      final button = find.widgetWithText(TextButton, 'Try again');
      expect(pressed(tester, button), isNotNull);
      f.w
        ..sending = true
        ..changed();
      await tester.pump();
      expect(pressed(tester, button), isNull);
      f.w.sending = false;
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('a question names the page it was asked from', (tester) async {
    for (final (context, words) in [
      (
        page('browser', {'url': 'https://desk.example', 'title': 'Oak desk'}),
        'Asked from Oak desk',
      ),
      (page('room-layout'), 'Asked from Room layout'),
      (const <String, dynamic>{}, 'No page included'),
    ]) {
      await open(tester, asked: {...question, ...context});
      expect(find.text(words), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    }
  });

  testWidgets('the form for a wrong answer opens in place with the keyboard, '
      'keeps its text when the mark fails, and closes with Esc', (
    tester,
  ) async {
    final f = await open(tester, size: const Size(1200, 600));
    var fails = true;
    final marks = <Object?>[];
    f.service = (request) {
      if (!request.url.path.endsWith('/wrong')) return null;
      if (fails) return http.Response('{"error":"Down"}', 500);
      marks.add((jsonDecode(request.body) as Json)['note']);
      return http.Response('{}', 200);
    };
    final form = find.widgetWithText(FilledButton, 'Mark as wrong');
    Future<void> press(Finder on) async {
      await tester.tap(on, kind: PointerDeviceKind.mouse);
      await tester.pumpAndSettle();
    }

    await press(find.byTooltip('This was wrong'));
    expect(find.byType(Dialog), findsNothing);
    expect(form, findsOneWidget);
    // All of it, above the message box.
    expect(
      tester.getRect(find.text('Cancel')).bottom,
      lessThan(tester.getRect(find.byKey(const ValueKey('message-box'))).top),
    );
    expect(find.text('Cancel').hitTestable(), findsOneWidget);
    tester.testTextInput.enterText('It is 90 cm');
    await tester.pump();
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(form, findsNothing);

    await press(find.byTooltip('This was wrong'));
    expect(find.text('It is 90 cm'), findsOneWidget);
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.pumpAndSettle();
    expect(f.w.error, isNotNull);
    // Still typing in the form, which Esc closes.
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(form, findsNothing);
    // The keyboard is in the panel again, not nowhere.
    final on = FocusManager.instance.primaryFocus!;
    expect(
      [on, ...on.ancestors].map((node) => node.debugLabel),
      contains('Chat panel'),
    );
    await press(find.byTooltip('This was wrong'));
    expect(find.text('It is 90 cm'), findsOneWidget);

    fails = false;
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.pumpAndSettle();
    expect(marks, ['It is 90 cm']);
    await tester.pumpWidget(const SizedBox());
  }, variant: TargetPlatformVariant.desktop());

  testWidgets("correcting a reply's project says where it went", (
    tester,
  ) async {
    final f = await open(
      tester,
      run: {
        'status': 'completed',
        'projectId': 'hand',
        'projectName': 'Hand',
        'projectBy': 'agent',
      },
    );
    final asked = <String>[];
    f.service = (request) {
      if (request.url.path == '/api/projects') {
        return http.Response(
          jsonEncode([
            for (final name in ['Hand', 'Arm'])
              {
                'id': name.toLowerCase(),
                'name': name,
                'page': {'version': 0, 'text': ''},
              },
          ]),
          200,
        );
      }
      if (request.url.path == '/api/runs/run/project') {
        asked.add(request.body);
        return http.Response('{}', 200);
      }
      return null;
    };
    await tester.tap(find.byTooltip('What this reply is about'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(MenuItemButton, 'Arm'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    expect(asked, ['{"projectId":"arm"}']);
    expect(find.text('This reply is in Arm now.'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('the row fits a phone with large text, and its buttons are large '
      'enough to press', (tester) async {
    tester.platformDispatcher.textScaleFactorTestValue = 1.6;
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    await open(
      tester,
      // The narrowest panel a desktop-width window docks; the test platform is
      // Android, so the sizes are a phone's.
      size: const Size(900, 740),
      run: {
        'status': 'completed',
        'projectId': 'p',
        'projectName': 'A project with quite a long name',
        'projectBy': 'agent',
      },
    );
    // The whole button, not only what lies right of the text's edge.
    await tester.tapAt(
      tester.getRect(again('Copy answer')).centerLeft + const Offset(2, 0),
    );
    await tester.pump();
    expect(find.byTooltip('Copied'), findsOneWidget);
    await tester.pump(const Duration(seconds: 2));
    for (final name in ['Copy answer', 'This was wrong', 'Ask again']) {
      expect(
        tester.getSize(again(name)).shortestSide,
        greaterThanOrEqualTo(44),
      );
    }
    await tester.tap(find.byTooltip('This was wrong'));
    await tester.pumpAndSettle();
    expect(find.text('Cancel'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });
}
