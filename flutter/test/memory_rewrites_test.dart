import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/memory_rewrites.dart';
import 'package:relay_flutter/relay_api.dart';

void main() {
  testWidgets(
    'A conflict stays visible when a poll removes the last card during review',
    (tester) async {
      final shown = ValueNotifier(true);
      addTearDown(shown.dispose);
      final api = RelayApi(
        Uri.parse('http://localhost'),
        client: MockClient(
          (request) async =>
              http.Response('{"error":"This suggestion changed."}', 409),
        ),
      );
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: ValueListenableBuilder<bool>(
              valueListenable: shown,
              builder: (_, visible, _) => visible
                  ? MemoryRewrites(
                      api: api,
                      refresh: () async {},
                      changes: const [
                        {
                          'proposalId': 'p',
                          'runId': 'r',
                          'key': 'notes',
                          'owner': 'Shared',
                          'before': 'Use paper.',
                          'proposed': {
                            'content': 'Use a tablet.',
                            'words': 'tablet',
                          },
                        },
                      ],
                    )
                  : const SizedBox.shrink(),
            ),
          ),
        ),
      );
      await tester.tap(find.text('Review changes'));
      await tester.pumpAndSettle();
      shown.value = false;
      await tester.pumpAndSettle();
      expect(find.byType(MemoryRewrites), findsNothing);
      await tester.tap(find.text('Approve'));
      await tester.pumpAndSettle();
      expect(find.text('This suggestion changed.'), findsOneWidget);
    },
  );

  for (final action in ['Approve all', 'Review changes', 'Dismiss']) {
    testWidgets('Memory suggestions on a narrow screen — $action', (
      tester,
    ) async {
      final requests = <Json>[];
      var polls = 0;
      final api = RelayApi(
        Uri.parse('http://localhost'),
        client: MockClient((request) async {
          expect(request.url.path, '/api/memories/rewrites/run');
          requests.add(jsonDecode(request.body));
          if (action == 'Dismiss') {
            return http.Response(
              '{"error":"These suggestions have changed."}',
              409,
            );
          }
          return http.Response('', 204);
        }),
      );
      final snapshot = ConversationSnapshot.fromJson({
        'messages': [],
        'memoryRewrites': [
          for (final key in ['notes', 'titles'])
            {
              'proposalId': key,
              'runId': 'run',
              'key': key,
              'owner': 'Shared',
              'appliesTo': 'work',
              'before': 'Old $key',
              'proposed': {'content': 'New $key', 'words': 'New editor'},
            },
        ],
      });
      await tester.binding.setSurfaceSize(const Size(360, 680));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SingleChildScrollView(
              child: MemoryRewrites(
                api: api,
                refresh: () async {
                  polls++;
                },
                changes: snapshot.memoryRewrites,
              ),
            ),
          ),
        ),
      );
      expect(find.text('Update 2 memories?'), findsOneWidget);
      expect(find.text('Shared · notes · only for work'), findsOneWidget);
      await tester.tap(find.text(action));
      await tester.pumpAndSettle();
      if (action == 'Review changes') {
        expect(requests, isEmpty);
        expect(find.textContaining('Old notes'), findsOneWidget);
        expect(find.textContaining('New editor'), findsNWidgets(2));
        await tester.tap(find.byType(Checkbox).first);
        await tester.enterText(
          find.byType(TextFormField).last,
          'Edited titles',
        );
        await tester.pumpAndSettle();
        await tester.tap(find.text('Approve selected'));
        await tester.pumpAndSettle();
        expect(requests.single['changes'], [
          {'proposalId': 'titles', 'content': 'Edited titles'},
        ]);
      } else {
        expect(requests.single['changes'], [
          {'proposalId': 'notes'},
          {'proposalId': 'titles'},
        ]);
      }
      expect(
        requests.single['action'],
        action == 'Dismiss' ? 'dismiss' : 'approve',
      );
      if (action == 'Dismiss') {
        expect(find.text('These suggestions have changed.'), findsOneWidget);
      }
      expect(polls, 1);
    });
  }
}
