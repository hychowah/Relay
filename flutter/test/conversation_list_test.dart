import 'dart:async';
import 'dart:convert';

import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/new_conversation.dart';
import 'package:relay_flutter/phone_bar_hiding.dart';
import 'package:relay_flutter/relay_api.dart';

import 'support/fixture.dart';

void main() {
  WidgetController.hitTestWarningShouldBeFatal = true;

  String ago(Duration time) =>
      DateTime.now().subtract(time).toUtc().toIso8601String();

  /// An app with four chats, which the fake server moves to Trash and back.
  /// [shown] is open.
  Future<(Fixture, List<Json>, List<String>)> open(
    WidgetTester tester, {
    String? shown = 'desk',
    Size size = const Size(1200, 800),
    List<Json> bots = const [],
    PhoneBarHiding? phoneBar,
  }) async {
    final f = Fixture(), trash = <String>[];
    final chats = <Json>[
      for (final (id, title, age) in [
        ('desk', 'Standing desk', const Duration(minutes: 24)),
        ('chair', 'Chair clearance', const Duration(hours: 3)),
        ('lamp', 'Lamp order', const Duration(days: 2)),
        ('arm', 'Monitor arm', const Duration(days: 4)),
      ])
        {
          'id': id,
          'title': title,
          'createdAt': ago(age),
          'pinned': id == 'arm',
          if (id == 'desk') ...{'projectId': 'p', 'projectName': 'Desk refit'},
          if (id == 'arm' && bots.isNotEmpty) 'botId': bots.first['id'],
        },
    ];
    f.service = (request) {
      final path = request.url.path, parts = request.url.pathSegments;
      http.Response answer(Object data) => http.Response(jsonEncode(data), 200);
      if (path == '/api/conversations' && request.method == 'GET') {
        final q = (request.url.queryParameters['q'] ?? '').toLowerCase();
        return answer([
          for (final chat in chats)
            if (!trash.contains(chat['id']) &&
                (chat['title'] as String).toLowerCase().contains(q))
              chat,
        ]);
      }
      if (path == '/api/trash') {
        return answer([
          for (final chat in chats)
            if (trash.contains(chat['id'])) chat,
        ]);
      }
      if (parts.length < 3 || parts[1] != 'conversations') return null;
      final chat = chats.where((c) => c['id'] == parts[2]).firstOrNull;
      if (chat == null) return null;
      if (request.method == 'DELETE') {
        trash.add(parts[2]);
        return answer({'trashed': true});
      }
      if (path.endsWith('/restore')) {
        trash.remove(parts[2]);
        return answer(chat);
      }
      if (parts.length > 3) return null;
      return answer({
        'conversation': chat,
        'messages': [
          {
            'id': 'm-${parts[2]}',
            'role': 'assistant',
            'text': 'In ${parts[2]}',
          },
        ],
        'runs': [],
        'tools': [],
        'commands': [],
      });
    };
    f.w
      ..apps = [for (final app in apps) WorkspaceApp.fromJson(app)]
      ..bots = bots;
    tester.view.physicalSize = size;
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      RelayApp(
        workspace: f.w,
        initialChatOpen: true,
        phoneBar: phoneBar,
        saveDraft: (_) async {},
      ),
    );
    if (shown != null) await f.w.selectConversation(shown);
    await tester.pumpAndSettle();
    return (f, chats, trash);
  }

  final history = find.byTooltip('Conversation history');
  final search = find.widgetWithText(TextField, 'Search conversations');
  final box = find.byKey(const ValueKey('message-box'));

  Future<void> close(WidgetTester tester) =>
      tester.pumpWidget(const SizedBox());

  // First: the panel's theme keeps the platform of the first test that uses it.
  testWidgets('on a phone with large text the list fits, its buttons are large '
      'enough to press, and Back closes it before the chat', (tester) async {
    tester.platformDispatcher.textScaleFactorTestValue = 1.6;
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    await open(
      tester,
      size: const Size(360, 740),
      phoneBar: PhoneBarHiding(),
      bots: [
        {'id': 'helper', 'name': 'A bot with quite a long name', 'appIds': []},
      ],
    );
    await tester.tap(history);
    await tester.pumpAndSettle();
    for (final name in ['Pin conversation', 'Move conversation to Trash']) {
      final button = find.ancestor(
        of: find.byTooltip(name).first,
        matching: find.byType(IconButton),
      );
      expect(
        tester.getSize(button).shortestSide,
        greaterThanOrEqualTo(44),
        reason: '$name ${tester.getSize(button)}',
      );
    }
    await tester.tap(find.byTooltip('Move conversation to Trash').first);
    await tester.pumpAndSettle();
    expect(find.text('Move to Trash'), findsOneWidget);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(search, findsNothing);
    expect(find.text('In desk'), findsOneWidget);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.text('In desk'), findsNothing);
    await close(tester);
  });

  testWidgets('beside a page the list covers the chat, and Esc closes it '
      'before it stops a reply', (tester) async {
    final (f, _, _) = await open(tester);
    await tester.enterText(box, 'My draft');
    await tester.tap(history, kind: PointerDeviceKind.mouse);
    await tester.pumpAndSettle();
    expect(find.text('In desk'), findsNothing);
    expect(find.text('Desk refit, 24 min ago'), findsOneWidget);
    expect(find.text('3 h ago'), findsOneWidget);
    // The keyboard is in the search at once.
    tester.testTextInput.enterText('chair');
    await tester.pump(const Duration(milliseconds: 300));
    await tester.pumpAndSettle();
    expect(find.text('Chair clearance'), findsOneWidget);
    expect(find.text('Lamp order'), findsNothing);
    tester.testTextInput.enterText('sofa');
    await tester.pump(const Duration(milliseconds: 300));
    await tester.pumpAndSettle();
    expect(find.textContaining('No conversation matches'), findsOneWidget);

    f.w.sending = true;
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(search, findsNothing);
    expect(find.text('In desk'), findsOneWidget);
    expect(find.text('My draft'), findsOneWidget);
    expect(tester.widget<TextField>(box).focusNode!.hasFocus, isTrue);
    f.w.sending = false;
    await close(tester);
  }, variant: TargetPlatformVariant.desktop());

  testWidgets('a wide panel shows the list beside the chat, and the message '
      'keeps its cursor as the list comes and goes', (tester) async {
    final (f, _, _) = await open(tester);
    await tester.tap(box);
    await tester.enterText(box, 'My draft');
    for (final wide in [true, false]) {
      await tester.tap(find.byTooltip('Conversation options'));
      await tester.pumpAndSettle();
      await tester.tap(
        find.text(wide ? 'Expand conversation' : 'Show workspace'),
      );
      await tester.pump();
      tester.widget<TextField>(box).focusNode!.requestFocus();
      await tester.pumpAndSettle();
      expect(search, wide ? findsOneWidget : findsNothing);
      expect(history, wide ? findsNothing : findsOneWidget);
      expect(find.text('In desk'), findsOneWidget);
      expect(find.text('My draft'), findsOneWidget);
      expect(tester.widget<TextField>(box).focusNode!.hasFocus, isTrue);
    }
    await tester.tap(find.byTooltip('Conversation options'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Expand conversation'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Chair clearance'));
    await tester.pumpAndSettle();
    expect(f.w.conversationId, 'chair');
    expect(find.text('In chair'), findsOneWidget);
    expect(search, findsOneWidget);
    await close(tester);
  }, variant: TargetPlatformVariant.desktop());

  testWidgets('the options menu moves the chat to Trash with a second, red '
      'press, and Undo brings it back', (tester) async {
    final (f, _, trash) = await open(tester);
    final item = find.widgetWithText(MenuItemButton, 'Move to Trash');
    Future<void> arm() async {
      await tester.tap(find.byTooltip('Conversation options'));
      await tester.pumpAndSettle();
      await tester.tap(item);
      await tester.pump(const Duration(milliseconds: 100));
      expect(trash, isEmpty);
    }

    // A double click is one press, and a menu that closed forgets it.
    await arm();
    await tester.tap(item);
    await tester.pumpAndSettle();
    expect(trash, isEmpty);
    await tester.tapAt(const Offset(5, 400));
    await tester.pumpAndSettle();
    await arm();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.tap(item);
    await tester.pumpAndSettle();
    expect(trash, ['desk']);
    expect(f.w.conversationId, isNull);
    await tester.tap(find.text('Undo'));
    await tester.pumpAndSettle();
    expect(trash, isEmpty);
    expect(f.w.conversationId, 'desk');
    expect(find.text('In desk'), findsOneWidget);
    await close(tester);
  });

  testWidgets('Trash from the list keeps the list, and Undo leaves the shown '
      'chat, also with reduced motion', (tester) async {
    tester.platformDispatcher.accessibilityFeaturesTestValue =
        const FakeAccessibilityFeatures(disableAnimations: true);
    addTearDown(tester.platformDispatcher.clearAccessibilityFeaturesTestValue);
    final (f, _, trash) = await open(tester);
    await tester.tap(history);
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Move conversation to Trash').at(1));
    await tester.pumpAndSettle();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.tap(find.text('Move to Trash'));
    await tester.pumpAndSettle();
    expect(trash, ['chair']);
    expect(find.text('Chair clearance'), findsNothing);
    await tester.tap(find.text('Undo'));
    await tester.pumpAndSettle();
    expect(find.text('Chair clearance'), findsOneWidget);
    expect(f.w.conversationId, 'desk');
    await close(tester);
  });

  testWidgets('the list shows the chats of the shown bot, and others on '
      'request', (tester) async {
    await open(
      tester,
      bots: [
        {'id': 'helper', 'name': 'Arm helper', 'appIds': []},
      ],
    );
    await tester.tap(history);
    await tester.pumpAndSettle();
    expect(find.text('Monitor arm'), findsNothing);
    await tester.tap(find.text('Personal chat'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('All conversations').last);
    await tester.pumpAndSettle();
    expect(find.text('Monitor arm'), findsOneWidget);
    expect(find.text('Standing desk'), findsOneWidget);
    await close(tester);
  });

  testWidgets('a list that cannot load says why and tries again, and a late '
      'answer does not replace a newer one', (tester) async {
    final (f, _, _) = await open(tester);
    final usual = f.service!;
    f.service = (request) => request.url.path == '/api/conversations'
        ? http.Response('{"error":"The list is down."}', 500)
        : usual(request);
    await tester.tap(history);
    await tester.pumpAndSettle();
    expect(find.textContaining('The list is down.'), findsOneWidget);
    expect(find.text('No conversations yet.'), findsNothing);
    final late = Completer<http.Response>();
    f.service = (request) =>
        request.url.path == '/api/conversations' &&
            (request.url.queryParameters['q'] ?? '').isEmpty
        ? late.future
        : usual(request);
    await tester.tap(find.text('Retry'));
    await tester.pump();
    await tester.enterText(search, 'chair');
    await tester.pump(const Duration(milliseconds: 300));
    await tester.pump();
    expect(find.text('Chair clearance'), findsOneWidget);
    late.complete(
      await usual(
        http.Request('GET', Uri.parse('http://localhost/api/conversations')),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Lamp order'), findsNothing);
    await close(tester);
  });

  testWidgets('a new chat starts with the last conversations and questions '
      'about the open page, which leave the draft alone', (tester) async {
    final (f, _, _) = await open(tester, shown: null);
    expect(find.text('Recent conversations'), findsOneWidget);
    expect(find.text('Lamp order'), findsOneWidget);
    expect(
      find.text('Monitor arm'),
      findsNothing,
      reason: 'Old, though pinned',
    );
    expect(find.text('Ask Relay'), findsWidgets);
    expect(find.text('Summarize this page'), findsNothing);
    // At the foot, next to the message box.
    expect(
      tester.getRect(box).top -
          tester.getRect(find.textContaining('open it first')).bottom,
      lessThan(60),
    );

    await f.w.openApp(f.w.apps.firstWhere((app) => app.id == 'room-layout'));
    await tester.pumpAndSettle();
    expect(find.text('Ask about Room layout'), findsWidgets);
    await tester.enterText(box, 'My draft');
    await tester.tap(find.text('Summarize this page'));
    await tester.pumpAndSettle();
    expect(f.sent!['text'], 'Summarize this page');
    expect(f.sent!['appContext'], isNotNull);
    expect(find.text('My draft'), findsOneWidget);
    await close(tester);
  });

  testWidgets('a new chat says that the page is left out, and asks nothing '
      'about it', (tester) async {
    final (f, _, _) = await open(tester, shown: null);
    await f.w.openApp(f.w.apps.firstWhere((app) => app.id == 'room-layout'));
    f.w
      ..includeContext = false
      ..changed();
    await tester.pumpAndSettle();
    expect(find.textContaining('The open page is left out.'), findsOneWidget);
    expect(find.text('Summarize this page'), findsNothing);
    await close(tester);
  });

  testWidgets('a recent conversation opens, and beside the list there are '
      'none', (tester) async {
    final (f, _, _) = await open(tester, shown: null);
    await tester.tap(find.text('Chair clearance'));
    await tester.pumpAndSettle();
    expect(f.w.conversationId, 'chair');
    await tester.tap(find.byTooltip('New conversation'));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Conversation options'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Expand conversation'));
    await tester.pumpAndSettle();
    expect(find.text('Recent conversations'), findsNothing);
    expect(find.text('Chair clearance'), findsOneWidget);
    await close(tester);
  });

  testWidgets('a chat picked just before the panel closes still opens', (
    tester,
  ) async {
    final (f, _, _) = await open(
      tester,
      size: const Size(360, 740),
      phoneBar: PhoneBarHiding(),
    );
    final usual = f.service!, answer = Completer<void>();
    f.service = (request) =>
        request.url.path == '/api/conversations/chair' && !answer.isCompleted
        ? answer.future.then((_) async => (await usual(request))!)
        : usual(request);
    await tester.tap(history);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Chair clearance'));
    await tester.pump();
    for (var i = 0; i < 2; i++) {
      await tester.binding.handlePopRoute();
      await tester.pumpAndSettle();
    }
    expect(box, findsNothing);
    answer.complete();
    await tester.pumpAndSettle();
    expect(f.w.conversationId, 'chair');
    expect(f.w.error, isNull);
    await close(tester);
  });

  testWidgets('the recent conversations stay right after the list beside the '
      'chat was searched, filtered or showed Trash', (tester) async {
    final (_, _, trash) = await open(
      tester,
      shown: null,
      bots: [
        {'id': 'helper', 'name': 'Arm helper', 'appIds': []},
      ],
    );
    Future<void> pick(String item) async {
      await tester.tap(find.byTooltip('Conversation options'));
      await tester.pumpAndSettle();
      await tester.tap(find.text(item));
      await tester.pumpAndSettle();
    }

    Finder recent(String title) => find.descendant(
      of: find.byType(NewConversation),
      matching: find.text(title),
    );
    expect(recent('Chair clearance'), findsOneWidget);

    // Searched, and the one found moved to Trash.
    await pick('Expand conversation');
    await tester.enterText(search, 'chair');
    await tester.pump(const Duration(milliseconds: 300));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Move conversation to Trash'));
    await tester.pumpAndSettle();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.tap(find.text('Move to Trash'));
    await tester.pumpAndSettle();
    expect(trash, ['chair']);
    await pick('Show workspace');
    expect(recent('Chair clearance'), findsNothing);
    expect(recent('Standing desk'), findsOneWidget);

    // Restored from Trash.
    await pick('Expand conversation');
    expect(tester.widget<TextField>(search).controller!.text, isEmpty);
    await tester.tap(find.text('Trash'));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Restore conversation'));
    await tester.pumpAndSettle();
    await pick('Show workspace');
    expect(recent('Chair clearance'), findsOneWidget);

    // Another bot's conversations listed.
    await pick('Expand conversation');
    await tester.tap(find.text('Personal chat'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Arm helper').last);
    await tester.pumpAndSettle();
    expect(find.text('Monitor arm'), findsOneWidget);
    await pick('Show workspace');
    expect(recent('Monitor arm'), findsNothing);
    expect(recent('Standing desk'), findsOneWidget);
    await close(tester);
  }, variant: TargetPlatformVariant.desktop());

  testWidgets('a search goes on when the list moves from over the chat to '
      'beside it, and ends with the list', (tester) async {
    await open(tester, size: const Size(700, 800));
    await tester.tap(history);
    await tester.pumpAndSettle();
    await tester.enterText(search, 'chair');
    await tester.pump(const Duration(milliseconds: 300));
    await tester.pumpAndSettle();
    tester.view.physicalSize = const Size(890, 800);
    await tester.pumpAndSettle();
    expect(find.text('In desk'), findsOneWidget, reason: 'Beside the chat');
    expect(find.text('Chair clearance'), findsOneWidget);
    expect(find.text('Lamp order'), findsNothing);
    tester.view.physicalSize = const Size(700, 800);
    await tester.pumpAndSettle();
    await tester.tap(history);
    await tester.pumpAndSettle();
    expect(find.text('Lamp order'), findsOneWidget);
    await close(tester);
  });
}
