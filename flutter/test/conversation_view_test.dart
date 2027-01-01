import 'package:flutter/gestures.dart' show PointerDeviceKind;
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/conversation_view.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/relay_api.dart';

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
}
