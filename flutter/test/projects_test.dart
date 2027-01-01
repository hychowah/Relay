import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/page_suggestions.dart';
import 'package:relay_flutter/projects.dart';
import 'package:relay_flutter/relay_api.dart';

import 'support/fixture.dart';

/// The server's projects: Arm, and what was asked of them.
class Projects {
  Projects(this.f) {
    f.service = _answer;
  }
  final Fixture f;
  final asked = <String>[];
  int version = 1;
  String page = 'Goal: a light arm\nHousing: 18 mm';
  Json? suggestion;

  http.Response? _answer(http.Request request) {
    final path = request.url.path;
    final body = request.body.isEmpty
        ? const <String, dynamic>{}
        : jsonDecode(request.body) as Json;
    if (request.method != 'GET') {
      asked.add('${request.method} $path ${request.body}'.trim());
    }
    if (path == '/api/projects') return f.reply([_arm()]);
    if (path.startsWith('/api/projects/arm/suggestion/')) {
      page = suggestion!['text'] as String;
      version++;
      suggestion = null;
      return f.reply(_arm());
    }
    if (path == '/api/memories/m1') {
      suggestion = {'id': 's3', 'text': 'Goal: a light arm\nMotor: open'};
      return f.reply({});
    }
    if (path == '/api/projects/arm/page') {
      if (body['version'] != version) {
        return http.Response(jsonEncode({'error': 'Changed.'}), 409);
      }
      page = body['text'] as String;
      version++;
      suggestion = null;
      return f.reply(_arm());
    }
    if (path == '/api/conversations/conversation') {
      return f.reply({
        'conversation': {
          'id': 'conversation',
          'projectId': 'arm',
          'projectName': 'Arm',
        },
        'messages': [],
      });
    }
    // The rest is the fixture's to answer, but for the move to a project.
    return path.endsWith('/project') ? http.Response('', 204) : null;
  }

  Json _arm() => {
    'id': 'arm',
    'name': 'Arm',
    'page': {'version': version, 'text': page},
    'suggestion': suggestion,
  };
}

void main() {
  testWidgets('a chat starts in the project chosen for it, and can move', (
    tester,
  ) async {
    final f = Fixture(), server = Projects(f);
    await f.w.start();
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: ListenableBuilder(
            listenable: f.w,
            builder: (_, _) => ProjectButton(f.w, () {}),
          ),
        ),
      ),
    );
    await tester.tap(find.text('Relay chooses'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Arm'));
    await tester.pumpAndSettle();
    expect(server.asked, isEmpty, reason: 'The chat is not saved yet');
    expect(find.text('Arm'), findsOneWidget);

    await f.w.newConversation();
    await f.w.send('Use 18 mm for the housing');
    expect(server.asked.first, contains('"projectId":"arm"'));

    server.asked.clear();
    await f.w.changeProject('another', null);
    expect(f.w.project?.name, 'Arm', reason: 'Chosen for another chat');
    await f.w.changeProject('conversation', null);
    expect(server.asked, [
      'PUT /api/conversations/another/project {"projectId":null}',
      'PUT /api/conversations/conversation/project {"projectId":null}',
    ]);
    await tester.pumpWidget(const SizedBox());
    f.w.dispose();
  });

  testWidgets(
    'a reply shows the project Relay chose, and the user puts it right',
    (tester) async {
      final f = Fixture(), server = Projects(f);
      await f.w.start();
      void show(Json run, [Json? chosen]) {
        f.w.snapshot = ConversationSnapshot.fromJson({
          'conversation': {'id': 'conversation', ...?chosen},
          'messages': [],
          'runs': [
            {'id': 'run', 'status': 'completed', ...run},
          ],
        });
        f.w.project = f.w.snapshot!.conversation!.project;
        f.w.changed();
      }

      show({'projectId': 'hand', 'projectName': 'Hand', 'projectBy': 'agent'});
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: ListenableBuilder(
              listenable: f.w,
              builder: (_, _) => Column(
                children: [
                  ProjectButton(f.w, () {}),
                  ReplyProject(f.w, f.w.snapshot!.runs.last, (_) {}),
                ],
              ),
            ),
          ),
        ),
      );
      expect(find.text('Hand'), findsNWidgets(2));
      expect(find.byIcon(relayChoosesIcon), findsOneWidget);
      await tester.tap(find.byTooltip('What this reply is about'));
      await tester.pumpAndSettle();
      expect(find.text('No project'), findsOneWidget);
      await tester.tap(find.text('Arm'));
      await tester.pumpAndSettle();
      expect(server.asked, ['PUT /api/runs/run/project {"projectId":"arm"}']);

      show({'projectBy': 'carried'});
      await tester.pumpAndSettle();
      expect(find.text('Relay chooses'), findsOneWidget);
      expect(find.text('No project'), findsOneWidget);

      const arm = {'projectId': 'arm', 'projectName': 'Arm'};
      show({...arm, 'projectBy': 'user'}, arm);
      await tester.pumpAndSettle();
      expect(find.byIcon(relayChoosesIcon), findsNothing);
      expect(find.byTooltip('What this reply is about'), findsNothing);
      await tester.pumpWidget(const SizedBox());
      f.w.dispose();
    },
  );

  testWidgets(
    'the user accepts a suggestion as shown, and a stale edit keeps its text',
    (tester) async {
      tester.view.physicalSize = const Size(1000, 1400);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final f = Fixture(), server = Projects(f);
      f.memories = [
        {
          'id': 'm1',
          'key': 'housing',
          'content': 'Use 20 mm',
          'statedAt': '2026-12-20T09:00:00.000Z',
        },
      ];
      const suggested = 'Goal: a light arm\nHousing: 20 mm\nMotor: open';
      server.suggestion = {
        'id': 's1',
        'text': suggested,
        'conversationId': 'conversation',
      };
      f.w.snapshot = ConversationSnapshot.fromJson({
        'messages': [],
        'openSuggestions': ['s1'],
      });
      ToolRecord suggest(String id) => ToolRecord.fromJson({
        'id': id,
        'runId': 'run',
        'name': 'project_page_suggest',
        'status': 'completed',
        'output': {
          'suggestionId': id,
          'projectId': 'arm',
          'projectName': 'Arm',
        },
      });
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: PageSuggestions(f.w, [suggest('s0'), suggest('s1')], () {}),
          ),
        ),
      );
      expect(find.text('Suggested a change to Arm’s page'), findsNWidgets(2));
      await tester.tap(find.text('Review'));
      await tester.pumpAndSettle();
      expect(find.text('Housing: 18 mm'), findsOneWidget);
      expect(find.text('Motor: open'), findsOneWidget);
      expect(find.text('Use 20 mm'), findsOneWidget, reason: 'Its memories');

      await tester.tap(find.text('Accept'));
      await tester.pumpAndSettle();
      expect(server.page, suggested);
      expect(find.text('Accept'), findsNothing);

      await tester.tap(find.text('Edit'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(EditableText).last, 'My own page');
      server.version++;
      await tester.tap(find.text('Save page'));
      await tester.pumpAndSettle();
      expect(find.text('My own page'), findsOneWidget);
      expect(find.textContaining('so this was not saved'), findsOneWidget);
      expect(server.page, suggested);
      await tester.tap(find.text('Close').last);
      await tester.pumpAndSettle();

      server.suggestion = {
        'id': 's2',
        'text': 'Housing: 20 mm',
        'conversationId': 'conversation',
      };
      await tester.tap(find.text('Close'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Review'));
      await tester.pumpAndSettle();
      expect(find.text('Accept'), findsOneWidget);
      await tester.tap(find.byTooltip('Forget memory'));
      await tester.pumpAndSettle();
      await tester.pump(const Duration(milliseconds: 400));
      await tester.tap(find.text('Forget'));
      await tester.pumpAndSettle();
      expect(find.text('Accept'), findsNothing, reason: 'It may hold it');
      expect(find.text('The page may still say what you forgot'), findsOne);
      expect(find.text('Housing: 20 mm'), findsOneWidget);
      expect(server.page, suggested, reason: 'The page is the user’s');
      await tester.tap(find.text('Take out'));
      await tester.pumpAndSettle();
      expect(server.page, 'Goal: a light arm\nMotor: open');
      expect(find.text('Take out'), findsNothing);

      server.asked.clear();
      await tester.tap(find.text('Add memory'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField).first, 'motor');
      await tester.enterText(find.byType(TextField).last, 'Undecided');
      await tester.tap(find.text('Save memory'));
      await tester.pumpAndSettle();
      expect(server.asked.single, contains('"projectId":"arm"'));
    },
  );

  test('a suggestion shows only the lines it changes, in order', () {
    String shown(String before, String after) => changedLines(
      before,
      after,
    ).map((line) => '${line.added ? '+' : '-'}${line.text}').join(' ');
    expect(shown('a\nb\nc', 'a\nx\nc\nd'), '-b +x +d');
    expect(shown('a\nb', 'b'), '-a');
    expect(shown('a', 'a'), '');
    expect([shown('a', ''), shown('', 'a')], ['-a', '+a']);
  });
}
