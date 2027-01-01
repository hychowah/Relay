import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/agent_steps.dart';
import 'package:relay_flutter/conversation_view.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/workspace.dart';

void main() {
  testWidgets('an answer is marked wrong with a note, and the mark undone', (
    tester,
  ) async {
    final requests = <String>[];
    String? note;
    Json chat() => {
      'conversation': {'id': 'chat', 'title': 'Chat'},
      'messages': [
        {'id': 'q', 'role': 'user', 'text': 'Which limit?'},
        {'id': 'a1', 'role': 'assistant', 'text': 'Let me look.'},
        {'id': 'a2', 'role': 'assistant', 'text': '20 mm'},
      ],
      'wrongAnswers': [
        if (note != null) {'messageId': 'a2', 'by': 'user', 'note': note},
      ],
    };
    final api = RelayApi(
      Uri.parse('http://localhost'),
      client: MockClient((request) async {
        if (request.url.path.endsWith('/wrong')) {
          requests.add('${request.method} ${request.url.path}');
          note = request.method == 'PUT'
              ? (jsonDecode(request.body) as Json)['note'] as String
              : null;
          return note == null
              ? http.Response('', 204)
              : http.Response('{}', 200);
        }
        return http.Response(jsonEncode(chat()), 200);
      }),
    );
    final workspace = Workspace(
      api: api,
      deviceId: 'device',
      pages: (_, _) => throw StateError('No page opens here'),
      saveConversation: (_) async {},
    )..conversationId = 'chat';
    addTearDown(workspace.dispose);
    await workspace.refresh();
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: ListenableBuilder(
            listenable: workspace,
            builder: (_, _) => ConversationMessages(
              workspace: workspace,
              controller: ScrollController(),
              onSelected: () {},
              folds: StepFolds(),
              askAgain: (_) {},
              say: (_) {},
              empty: const SizedBox(),
            ),
          ),
        ),
      ),
    );
    await tester.pump();

    await tester.tap(find.byTooltip('This was wrong'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'It is 18 mm. ');
    await tester.tap(find.text('Mark as wrong'));
    await tester.pumpAndSettle();
    expect(requests, ['PUT /api/conversations/chat/messages/a2/wrong']);
    expect(find.text('Marked as wrong: It is 18 mm.'), findsOneWidget);
    expect(find.byTooltip('This was wrong'), findsNothing);

    await tester.tap(find.text('Undo'));
    await tester.pumpAndSettle();
    expect(requests.last, 'DELETE /api/conversations/chat/messages/a2/wrong');
    expect(find.byTooltip('This was wrong'), findsOneWidget);
  });
}
