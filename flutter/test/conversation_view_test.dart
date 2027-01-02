import 'dart:async';

import 'package:flutter/gestures.dart' show PointerDeviceKind;
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/conversation_view.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/phone_bar_hiding.dart';
import 'package:relay_flutter/relay_api.dart';

import 'support/fake_page.dart';
import 'support/fixture.dart';

void main() {
  testWidgets(
    'a long press on a reply on Android selects it and shows the copy menu',
    (tester) async {
      final f = Fixture()..current = 'conversation';
      f.messages = [
        {'role': 'assistant', 'text': 'A readable reply'},
      ];
      await f.w.start();
      tester.view.physicalSize = const Size(411, 891);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await tester.pumpWidget(
        RelayApp(workspace: f.w, saveDraft: (_) async {}),
      );
      await tester.pumpAndSettle();
      await tester.longPress(find.text('A readable reply'));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(find.text('Copy'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    },
    variant: TargetPlatformVariant.only(TargetPlatform.android),
  );

  testWidgets(
    'a selection in a long open step keeps its start while the chat scrolls, '
    'and copies across the step',
    (tester) async {
      final f = Fixture();
      f.w.conversationId = 'conversation';
      f.w.snapshot = ConversationSnapshot.fromJson({
        'messages': [
          {
            'id': 'ask',
            'role': 'user',
            'text': 'Pose the hand',
            'createdAt': '2026-12-09T08:00:00Z',
          },
          {
            'id': 'answer',
            'role': 'assistant',
            'text': 'Posed.',
            'createdAt': '2026-12-09T08:00:09Z',
          },
        ],
        'runs': [
          {
            'id': 'run',
            'status': 'completed',
            'startedAt': '2026-12-09T08:00:01Z',
          },
        ],
        'tools': [
          {
            'id': 'pose',
            'runId': 'run',
            'name': 'app_call',
            'input': {
              'operation': 'hand.pose',
              'arguments': {
                for (var i = 0; i < 120; i++) 'joint $i': 'line $i',
              },
            },
            'output': {'status': 'ok'},
          },
        ],
      });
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
      tester.view.physicalSize = const Size(1400, 900);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await tester.pumpWidget(
        RelayApp(workspace: f.w, saveDraft: (_) async {}),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.textContaining('Used', findRichText: true));
      await tester.pumpAndSettle();

      final json = find.text('hand.pose');
      final chat = find.byType(ConversationMessages);
      final list = tester.state<ScrollableState>(
        find.descendant(of: chat, matching: find.byType(Scrollable)).first,
      );
      // The call's first line near the top of the chat.
      list.position.jumpTo(
        list.position.pixels +
            tester.getTopLeft(chat).dy +
            40 -
            tester.getTopLeft(json).dy,
      );
      await tester.pump();
      final gesture = await tester.startGesture(
        tester.getTopLeft(json) + const Offset(1, 6),
        kind: PointerDeviceKind.mouse,
      );
      await gesture.moveBy(const Offset(40, 0));
      await tester.pump();
      // Towards the newest message, as the wheel or a drag past the edge does.
      list.position.jumpTo(list.position.pixels - 300);
      await tester.pump();
      await gesture.moveBy(const Offset(0, 40));
      await tester.pump();
      await gesture.up();
      await tester.pump();
      await tester.sendKeyDownEvent(LogicalKeyboardKey.metaLeft);
      await tester.sendKeyEvent(LogicalKeyboardKey.keyC);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.metaLeft);
      await tester.pump();
      expect(copied, startsWith('hand.pose'));
      expect(copied, contains('line 5'));
      await tester.pumpWidget(const SizedBox());
    },
    variant: TargetPlatformVariant.only(TargetPlatform.macOS),
  );

  const room = 'room-layout';
  Json zone(String name) => {
    'viewId': 'room',
    'state': {'zone': name},
  };
  Json link(String appId, String id) => {
    'appId': appId,
    'id': id,
    'view': zone(id),
    'href': '#$appId/$id',
  };

  /// A chat whose reply is [text], after a result that gave links to Room's
  /// two zones and to an app that is gone. [asked] lists what the client asks
  /// of the server from then on, apart from reading this chat again.
  Future<({Fixture f, List<String> asked})> answered(
    WidgetTester tester,
    String text, {
    Size size = const Size(1400, 900),
  }) async {
    final f = Fixture()..current = 'conversation';
    // Opening chat again after a pause would start a new one.
    String at(int seconds) => DateTime.now()
        .toUtc()
        .add(Duration(seconds: seconds))
        .toIso8601String();
    f.messages = [
      {
        'id': 'ask',
        'role': 'user',
        'text': 'What stands where?',
        'createdAt': at(-9),
      },
      {'id': 'answer', 'role': 'assistant', 'text': text, 'createdAt': at(-1)},
    ];
    f.runs = [
      {'id': 'run', 'status': 'completed', 'startedAt': at(-8)},
    ];
    f.tools = [
      {
        'id': 'call',
        'runId': 'run',
        'name': 'app_call',
        'input': {'appId': room, 'operation': 'layout.inspect'},
        'output': {
          'data': {},
          'links': [link(room, 'work'), link(room, 'rest'), link('gone', 'a')],
        },
      },
    ];
    tester.view.physicalSize = size;
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await f.w.start();
    await tester.pumpWidget(
      RelayApp(
        workspace: f.w,
        initialChatOpen: true,
        saveDraft: (_) async {},
        phoneBar: size.width < 720 ? PhoneBarHiding() : null,
      ),
    );
    await tester.pumpAndSettle();
    final asked = <String>[];
    f.service = (request) {
      final line = '${request.method} ${request.url.path}';
      if (line != 'GET /api/conversations/conversation') asked.add(line);
      return null;
    };
    return (f: f, asked: asked);
  }

  Future<void> press(WidgetTester tester, String words) async {
    await tester.tapOnText(find.textRange.ofSubstring(words));
    await tester.pumpAndSettle();
  }

  for (final (width, size) in const [
    ('desktop', Size(1400, 900)),
    ('phone', Size(390, 844)),
  ]) {
    testWidgets('a link to a place in an app opens it in a new tab, then in '
        'that tab, at $width width, and sends nothing', (tester) async {
      final (:f, :asked) = await answered(
        tester,
        'See [the work zone](#$room/work) or [the rest zone](#$room/rest).',
        size: size,
      );
      await tester.enterText(
        find.widgetWithText(TextField, 'Ask a follow-up'),
        'Not sent yet',
      );
      await press(tester, 'the work zone');
      final tab = f.w.active!;
      final page = tab.page! as FakePage;
      expect(f.w.tabs, [tab]);
      expect(tab.appId, room);
      expect(page.lastCommand?['intent'], zone('work'));
      expect(asked, ['GET /api/apps/$room/view']);
      // On a phone the chat makes way for the page.
      final chat = find.byType(ConversationMessages).hitTestable();
      expect(chat, width == 'phone' ? findsNothing : findsOneWidget);
      if (width == 'phone') {
        await tester.tap(find.byTooltip('Toggle chat'));
        await tester.pumpAndSettle();
      }

      await press(tester, 'the rest zone');
      expect(f.w.tabs, [tab]);
      expect(tab.page, page);
      expect(page.lastCommand?['intent'], zone('rest'));
      expect(asked, hasLength(1));
      expect(f.acks, isEmpty);
      expect(f.w.error, isNull);
      if (width == 'phone') {
        await tester.tap(find.byTooltip('Toggle chat'));
        await tester.pumpAndSettle();
      }
      expect(find.text('Not sent yet').hitTestable(), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    });
  }

  testWidgets('a link that cannot open says why, and a heading link does '
      'nothing', (tester) async {
    final (:f, :asked) = await answered(
      tester,
      '[Work](#$room/work) [Gone](#gone/a) [Unknown](#$room/made-up) '
      '[Heading](#section)',
    );
    Finder banner(String words) => find.descendant(
      of: find.byType(MaterialBanner),
      matching: find.text(words),
    );
    await press(tester, 'Heading');
    expect(f.w.error, isNull);
    expect(f.w.tabs, isEmpty);
    await press(tester, 'Unknown');
    expect(
      banner('Relay does not know where this link goes. Ask again for it.'),
      findsOneWidget,
    );
    await press(tester, 'Gone');
    expect(banner('The linked app is unavailable.'), findsOneWidget);
    expect([...f.w.tabs, ...asked], isEmpty);

    f.appDown = true;
    await press(tester, 'Work');
    expect(banner('App is down.'), findsOneWidget);
    f.appDown = false;
    await tester.tap(find.text('Dismiss'));
    await press(tester, 'Work');
    final page = f.w.active!.page! as FakePage;
    expect(page.lastCommand?['intent'], zone('work'));
    expect(f.w.error, isNull);

    page.result = {'status': 'failed', 'error': 'This zone is no longer here.'};
    await press(tester, 'Work');
    expect(banner('This zone is no longer here.'), findsOneWidget);
    page.result = {'status': 'failed'};
    await press(tester, 'Work');
    expect(banner('The app could not open this.'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  test(
    'a view command made before a press on a link leaves its view',
    () async {
      final f = Fixture();
      addTearDown(f.w.dispose);
      await f.w.start();
      f.w.conversationId = 'conversation';
      await f.w.openApp(f.w.apps.first);
      f.commands = [f.command('late', 'browser')];
      await f.w.openView(room, zone('work'));
      final opened = f.w.active!;
      await f.w.refresh();
      expect(f.acks.single['status'], 'stale');
      expect((opened.appId, f.w.active), (room, opened));
      expect((opened.page! as FakePage).lastCommand?['intent'], zone('work'));
    },
  );

  for (final gone in [false, true]) {
    test(
      'a press on a link ends a view command under way in the same app, and '
      'asks for its own view after that${gone ? ', which is gone' : ''}',
      () async {
        final f = Fixture();
        addTearDown(f.w.dispose);
        await f.w.start();
        f.w.conversationId = 'conversation';
        final tab = await f.w.openApp(f.w.apps[1]);
        final page = tab.page! as FakePage;
        final agent = page.pending = Completer();
        f.commands = [f.command('agent', room)];
        final commands = f.w.refresh();
        await pumpEventQueue();
        final pressed = f.w.openView(room, zone('work'));
        Object? error;
        final ended = pressed.catchError((Object e) => error = e);
        await pumpEventQueue();
        // An app refuses a second view while it still answers the first.
        expect(page.lastCommand?['id'], 'agent');
        expect(page.cancelled, ['agent']);
        final answer = page.pending = Completer();
        page.generation = 9;
        agent.complete({'status': 'stale'});
        await pumpEventQueue();
        // The app reports the view it ended as a change of its own.
        page.changed(true);
        answer.complete(
          gone
              ? {'status': 'failed', 'error': 'This zone is no longer here.'}
              : {'status': 'applied', 'context': page.context},
        );
        await Future.wait([ended, commands]);
        expect(
          error,
          gone
              ? isA<StateError>().having(
                  (e) => e.message,
                  'message',
                  'This zone is no longer here.',
                )
              : isNull,
        );
        expect(f.acks.single['status'], 'stale');
        expect(page.lastCommand?['intent'], zone('work'));
        expect(page.lastCommand?['expectedGeneration'], 9);
      },
    );
  }

  test(
    'a view command made after a press waits for the view it opened',
    () async {
      final f = Fixture();
      addTearDown(f.w.dispose);
      await f.w.start();
      f.w.conversationId = 'conversation';
      final page = (await f.w.openApp(f.w.apps[1])).page! as FakePage;
      final answer = page.pending = Completer();
      final pressed = f.w.openView(room, zone('work'));
      await pumpEventQueue();
      f.commands = [f.command('agent', room)];
      final commands = f.w.refresh();
      await pumpEventQueue();
      expect(page.lastCommand?['intent'], zone('work'));
      page.pending = null;
      answer.complete({'status': 'applied', 'context': page.context});
      await Future.wait([pressed, commands]);
      expect(page.lastCommand?['id'], 'agent');
      expect(f.acks.single['status'], 'applied');
    },
  );

  test('a source still opening leaves no error on the view a link opened in '
      'its tab', () async {
    final f = Fixture();
    addTearDown(f.w.dispose);
    await f.w.start();
    final report = f.holdPages = Completer();
    final source = f.w.openSource(deskReport);
    await pumpEventQueue();
    f.holdPages = null;
    await f.w.openView('research', {'viewId': 'room'});
    report.complete();
    final tab = await source;
    expect(f.w.tabs, [tab]);
    expect(tab.report, isNull);
    expect(tab.error, isNull);
  });

  test('of two presses only the last one counts, also while the app still '
      'opens', () async {
    final f = Fixture();
    addTearDown(f.w.dispose);
    await f.w.start();
    final view = f.holdView = Completer();
    final first = f.w.openView(room, zone('work'));
    await pumpEventQueue();
    final second = f.w.openView(room, zone('rest'));
    await pumpEventQueue();
    expect(f.pages, isEmpty);
    view.complete();
    await Future.wait([first, second]);
    final page = f.pages.single;
    expect(page.lastCommand?['intent'], zone('rest'));

    // The app goes down after the first press: one press, one answer.
    f.w.closeTab(f.w.active!);
    f.appDown = true;
    final left = f.w.openView(room, zone('work'));
    final shown = f.w.openView(room, zone('rest'));
    await left;
    await expectLater(shown, throwsA(isA<RelayApiException>()));
  });
}
