import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/pages/browser_downloads.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/relay_api.dart';

import 'support/fixture.dart';

void main() {
  testWidgets('an image the agent copied shows in its turn, before the '
      'answer, and Save keeps it in Downloads', (tester) async {
    final folder = Directory.systemTemp.createTempSync('relay-chat-image-');
    addTearDown(() => folder.deleteSync(recursive: true));
    final messenger = GlobalKey<ScaffoldMessengerState>();
    final f = Fixture();
    f.w.conversationId = 'conversation';
    f.w.snapshot = ConversationSnapshot.fromJson({
      'messages': [
        {
          'id': 'ask',
          'role': 'user',
          'text': 'Copy the chart',
          'createdAt': '2026-12-07T05:00:00Z',
        },
        {
          'id': 'answer',
          'role': 'assistant',
          'text': 'Here is the chart.',
          'createdAt': '2026-12-07T05:00:09Z',
        },
      ],
      'runs': [
        {
          'id': 'run',
          'status': 'completed',
          'startedAt': '2026-12-07T05:00:01Z',
        },
      ],
      'tools': [
        {
          'id': 'copy',
          'runId': 'run',
          'name': 'app_call',
          'input': {'operation': 'browser.copyImage'},
          'output': {'name': 'chart.png'},
          'file': {'name': 'chart.png', 'mimeType': 'image/png'},
        },
      ],
    });
    await tester.pumpWidget(
      RelayApp(
        workspace: f.w,
        saveDraft: (_) async {},
        messenger: messenger,
        downloads: BrowserDownloads(messenger, folder: () async => folder),
      ),
    );
    final image = find.byWidgetPredicate(
      (w) => w is Image && w.image is NetworkImage,
    );
    expect(
      (tester.widget<Image>(image).image as NetworkImage).url,
      'http://localhost:3250/api/conversations/conversation/tools/copy/file',
    );
    expect(
      tester.getTopLeft(image).dy,
      lessThan(tester.getTopLeft(find.text('Here is the chart.')).dy),
    );

    await tester.ensureVisible(find.text('Save'));
    await tester.pump();
    await tester.tap(find.text('Save'));
    // The file is written for real, so the test lets real time pass.
    final notice = find.text('Saved chart.png');
    for (var i = 0; i < 50 && notice.evaluate().isEmpty; i++) {
      await tester.runAsync(
        () => Future<void>.delayed(const Duration(milliseconds: 10)),
      );
      await tester.pump();
    }
    expect(notice, findsOneWidget);
    expect(
      File('${folder.path}/chart.png').readAsStringSync(),
      '/api/conversations/conversation/tools/copy/file',
    );
    await tester.pumpWidget(const SizedBox());
  });
}
