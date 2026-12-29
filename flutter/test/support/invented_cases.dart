import 'dart:async';
import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/evaluation/test_cases.dart';
import 'package:relay_flutter/workspace_style.dart';

/// An invented Relay with these test cases and comparisons.
class InventedCases {
  String? off;

  /// Whether it answers nothing, or takes a change but its answer is lost.
  bool down = false, losesAnswers = false;

  /// Whether changes do not reach it.
  bool dropsChanges = false;

  /// Holds back the answers to changes until it is completed.
  Completer<void>? hold;

  /// Holds back what is read, which stays as it was when it was asked for.
  Completer<void>? holdsReads;
  int casesRead = 0, comparisonsRead = 0, comparisonReads = 0;
  List<Json> cases = [], comparisons = [];

  /// Each test case that can be opened, by its id, and the messages to choose.
  final opened = <String, Json>{};
  List<Json> messages = [];

  /// Each comparison that can be opened, by its id, and what its tries found.
  final compared = <String, Json>{};
  final found = <String, List<Json>>{};

  /// What was sent, such as `PUT /api/cases/one/checks`, with its fields.
  final sent = <(String, Json?)>[];
  final chats = <String>[];

  /// Holds back a chat that is opened.
  Completer<void>? holdsChat;

  late final api = RelayApi(
    Uri.parse('http://relay'),
    client: MockClient((request) async {
      if (down) return http.Response('No', 503);
      final path = request.url.path;
      http.Response reply(Object? data, [int status = 200]) =>
          http.Response.bytes(utf8.encode(jsonEncode(data)), status);
      if (!_routes.hasMatch('${request.method} $path')) {
        return reply({'error': 'Not found.'}, 404);
      }
      if (request.method != 'GET') {
        final body = request.body.isEmpty
            ? null
            : jsonDecode(request.body) as Json;
        sent.add(('${request.method} $path', body));
        // As Relay does, also when there is nothing to say.
        if (request.method == 'POST' &&
            !(request.headers['content-type'] ?? '').startsWith(
              'application/json',
            )) {
          return reply({'error': 'Send JSON.'}, 415);
        }
        await hold?.future;
        if (dropsChanges) return http.Response('No', 502);
        final (status, data) = change(request.method, path, body);
        if (losesAnswers) return http.Response('No', 502);
        return reply(data, status);
      }
      final answer = read(request.url, reply);
      await holdsReads?.future;
      return answer;
    }),
  );

  /// All that these screens can ask of Relay.
  static final _routes = RegExp(
    r'^(GET /api/(projects|cases|comparisons|(cases|comparisons)/[^/]+|cases/[^/]+/messages|attempts/[^/]+/found)'
    r'|(PUT /api/cases/[^/]+/(checks|source))|(POST /api/cases/[^/]+/(review|split))|(DELETE /api/cases/[^/]+)'
    r'|(POST /api/comparisons/[^/]+/(allow|end|score))|(POST /api/attempts/[^/]+/verdicts))$',
  );

  http.Response read(
    Uri url,
    http.Response Function(Object? data, [int status]) reply,
  ) {
    final path = url.path;
    if (path == '/api/cases') {
      casesRead++;
      return reply({'off': off, 'cases': cases});
    }
    if (path == '/api/projects') {
      return reply([
        for (final (id, name) in [('hand', 'Hand'), ('arm', 'Arm')])
          {
            'id': id,
            'name': name,
            'page': {'version': 0, 'text': ''},
          },
      ]);
    }
    if (path == '/api/comparisons') {
      comparisonsRead++;
      return reply(comparisons);
    }
    final [_, _, kind, id, ...rest] = path.split('/');
    if (kind == 'comparisons') {
      comparisonReads++;
      return compared[id] == null
          ? reply({'error': 'Comparison not found.'}, 404)
          : reply(compared[id]);
    }
    if (kind == 'attempts') {
      return found[id] == null
          ? reply({'error': 'Attempt not found.'}, 404)
          : reply(found[id]);
    }
    if (rest.isNotEmpty) {
      final words = url.queryParameters['q']!;
      return reply([
        for (final message in messages)
          if ((message['text'] as String).contains(words)) message,
      ]);
    }
    return opened[id] == null
        ? reply({'error': 'Test case not found.'}, 404)
        : reply(opened[id]);
  }

  /// What a change makes of a test case, as Relay does it.
  (int, Object?) change(String method, String path, Json? body) {
    final [_, _, kind, id, ...rest] = path.split('/');
    if (kind == 'attempts') return judged(id, body!);
    if (kind == 'comparisons' && rest.single == 'allow') {
      final view = compared[id]!, asked = view['permission'];
      if (asked['state'] != 'waiting') {
        return (409, {'error': 'This comparison does not wait.'});
      }
      final {'stamp': stamp, 'until': until, 'maxUsd': maxUsd} = body!;
      if (stamp is! String || until is! int || maxUsd is! num || maxUsd <= 0) {
        return (400, {'error': 'Name the stamp, its time and the limit.'});
      }
      if (view['offer']['now'] >= until) {
        return (409, {'error': 'This press came too late.'});
      }
      if (stamp != asked['stamp']) {
        return (409, {'error': 'What would be sent has changed since.'});
      }
      asked
        ..['state'] = 'given'
        ..['allowed'] = {'cases': asked['cases'], 'maxUsd': maxUsd, 'used': 0};
      return (200, view);
    }
    if (kind == 'comparisons' && rest.single == 'end') {
      final view = compared[id]!;
      if (view['status'] == 'running') {
        view['status'] = 'stopped';
        view['permission']
          ..['state'] = 'ended'
          ..['ended'] = 'over';
      }
      return (200, view);
    }
    if (kind == 'comparisons') return (200, compared[id]);
    final data = opened[id];
    if (data == null) return (404, {'error': 'Test case not found.'});
    if (method == 'DELETE') {
      opened.remove(id);
      cases.removeWhere((item) => item['id'] == id);
      return (200, {'deleted': true});
    }
    if (rest.single == 'split') return (201, opened['split']);
    if (body!['version'] != data['version']) {
      return (409, {'error': 'The checks have changed since.'});
    }
    switch (rest.single) {
      case 'checks':
        editChecks(id, (_) => (body['checks'] as List).cast<Json>());
      case 'source':
        data['expected']['data']['source'] = body['messageId'];
        editChecks(id, (checks) => checks);
      case 'review':
        const states = {
          'confirm': 'confirmed',
          'keep': 'confirmed',
          'defer': 'deferred',
          'dismiss': 'dismissed',
          'withdraw': 'withdrawn',
        };
        data['status'] = states[body['decision']];
        data['membership'] = {
          'data': {'set': body['decision'] == 'keep' ? 'unseen' : 'regression'},
        };
        for (final item in cases) {
          if (item['id'] == id) item['status'] = data['status'];
        }
    }
    return (200, data);
  }

  /// Takes a person's verdict on one result.
  (int, Object?) judged(String attempt, Json verdict) {
    for (final view in compared.values) {
      for (final item in view['cases'] as List) {
        for (final tried in item['sides'] as List) {
          if (tried['attempt'] != attempt) continue;
          for (final check in tried['checks'] as List) {
            if (check['id'] != verdict['check']) continue;
            const total = {
              'right': 'right',
              'wrong': 'wrong',
              'to review': 'toReview',
            };
            final side = view['sides'][tried['side']];
            side[total[check['result']]]--;
            side[total[verdict['result']]]++;
            if (check['result'] == 'to review') view['unjudged']--;
            check
              ..['result'] = verdict['result']
              ..['by'] = 'user';
          }
          return (200, view);
        }
      }
    }
    return (404, {'error': 'Attempt not found.'});
  }

  /// Changes the checks as another window or device does.
  void editChecks(String id, List<Json> Function(List<Json> checks) edit) {
    final data = opened[id]!, expected = data['expected'] as Json;
    expected['data']['checks'] = edit(
      (expected['data']['checks'] as List).cast<Json>(),
    );
    expected['revision'] = (expected['revision'] as int) + 1;
    data['version'] = '${expected['revision']}';
  }

  Future<void> open(
    WidgetTester tester, {
    Size size = const Size(1280, 860),
    Brightness brightness = Brightness.light,
  }) async {
    tester.view
      ..physicalSize = size
      ..devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      MaterialApp(
        debugShowCheckedModeBanner: false,
        theme: workspaceTheme(brightness),
        home: Builder(
          builder: (context) => TextButton(
            onPressed: () => showDialog<void>(
              context: context,
              builder: (_) => TestCasesDialog(
                api: api,
                onChat: (id) async {
                  chats.add(id);
                  await holdsChat?.future;
                },
              ),
            ),
            child: const Text('Open'),
          ),
        ),
      ),
    );
    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();
  }
}

Json report({String by = 'user', String kind = 'wrong', String at = '27'}) => {
  'by': by,
  'kind': kind,
  'at': '2026-12-${at}T10:05:00.000Z',
  'withdrawnAt': null,
};

Json testCase(
  String question, {
  String status = 'candidate',
  bool heldBack = false,
  String? unavailable,
  List<Json>? reports,
}) => {
  'id': question,
  'status': status,
  'createdAt': '2026-12-20T10:00:00.000Z',
  'reports': reports ?? [report()],
  'heldBack': heldBack,
  if (unavailable == null) 'question': question else 'unavailable': unavailable,
};

/// A test case as it opens: 20 mm for the prototype was saved two seconds too
/// late, so the answer had 18 mm.
Json openedCase(String id, {String status = 'candidate'}) => {
  'id': id,
  'chatId': 'print',
  'messageId': 'answer',
  'status': status,
  'createdAt': '2026-12-27T10:05:00.000Z',
  'reports': [
    {...report(), 'id': 1, 'note': 'The prototype is different', 'moved': null},
    {...report(by: 'agent'), 'id': 2, 'note': 'It is 20 mm', 'moved': null},
  ],
  'question': {
    'id': 'question',
    'text': 'Which housing does the prototype need?',
    'at': '2026-12-27T10:00:05.000Z',
  },
  'answer': {
    'id': 'answer',
    'text': 'It needs 18 mm.',
    'at': '2026-12-27T10:00:07.000Z',
  },
  'inputs': {
    'data': {
      'questionId': 'question',
      'releaseId': null,
      'cutoff': {'position': 7, 'at': '2026-12-27T10:00:06.000Z'},
      'project': {'id': 'hand'},
      'bot': null,
      'reads': [
        {
          'step': 1,
          'path': 'context',
          'toolId': null,
          'returned': ['old', 'cover'],
          'leftOut': ['cover'],
          'included': ['old'],
        },
      ],
    },
  },
  'expected': {
    'revision': 1,
    'data': {
      'source': 'said',
      'checks': [
        check('same', 'flagged', {'messageId': 'question'}, 'new', 'old'),
        check(
          'later',
          'next use',
          {
            'text': 'What is the housing for the prototype?',
            'projectId': 'hand',
          },
          'new',
          'old',
        ),
      ],
    },
  },
  'version': '1',
  'unusable': <String>[],
  'values': [
    value('old', '18 mm', '2026-12-01T09:00:00.000Z'),
    value('new', '20 mm', '2026-12-27T10:00:08.000Z', only: 'prototype'),
    {...value('cover', '3 mm', '2026-12-01T09:00:00.000Z'), 'key': 'cover'},
  ],
  'messages': [
    {
      'id': 'said',
      'text': 'Use 20 mm for the prototype only.',
      'at': '2026-12-27T10:00:00.000Z',
      'chatId': 'bench',
    },
  ],
  'searches': <Json>[],
  'page': {'project': 'Hand', 'version': 0, 'text': ''},
  'missing': {
    'retrieval': <String>[],
    'manager': ['tools', 'invented'],
  },
};

Json check(
  String id,
  String role,
  Json question,
  String expects,
  String forbids,
) => {
  'id': id,
  'role': role,
  'question': question,
  'expects': {'versionId': expects},
  'forbids': [
    {'versionId': forbids},
  ],
  'source': 'said',
  'verified': false,
};

Json value(String id, String content, String savedAt, {String only = ''}) => {
  'versionId': id,
  'botId': null,
  'projectId': 'hand',
  'key': 'housing',
  'appliesTo': only,
  'content': content,
  'savedAt': savedAt,
  'source': null,
};

/// One version in a comparison.
Json side(String name, {int right = 0, int times = 1, String? model}) => {
  'name': name,
  'right': right,
  'times': times,
  'model': ?model,
};

/// What it took to find a value that stood last in the context.
Json measured() => {
  'memories': 102,
  'characters': 8892,
  'ms': 3.21,
  'conflicting': 1,
  'places': [
    <String, dynamic>{'by': 'context', 'at': 102, 'of': 102},
    <String, dynamic>{'by': 'memory_search', 'at': 1, 'of': 20},
  ],
};

/// A comparison as it opens, of what each side did on each test case: one word
/// for each check, or how the try ended.
Json openedComparison(
  Map<String, List<List<String>>> tried, {
  String kind = 'retrieval',
  List<Json>? sides,
  String status = 'done',
}) {
  sides ??= [side('@.'), side('@.+ranking=../quick')];
  const states = {'waiting', 'running', 'failed', 'ended', 'unheard of'};
  final cases = [
    for (final MapEntry(key: id, value: tries) in tried.entries)
      <String, dynamic>{
        'id': id,
        'chatSearch': true,
        'counted': [
          for (final check in tries.first.indexed)
            if (tries.every(
              (results) =>
                  !states.contains(results.first) &&
                  results.length > check.$1 &&
                  results[check.$1] != 'not tested',
            ))
              'check ${check.$1}',
        ],
        'sides': [
          for (final (index, results) in tries.indexed)
            <String, dynamic>{
              'side': index * sides.length ~/ tries.length,
              'attempt': '${id.replaceAll(RegExp(r'\W'), '-')}$index',
              'status': states.contains(results.first) ? results.first : 'done',
              'judgements': 1,
              'checks': [
                for (final (check, result) in results.indexed)
                  if (!states.contains(result))
                    <String, dynamic>{
                      'id': 'check $check',
                      'role': check == 0 ? 'flagged' : 'control',
                      'result': result,
                      'by': 'relay',
                      'scores': <String, dynamic>{},
                    },
              ],
            },
        ],
      },
  ];
  int count(int side, String result) => [
    for (final item in cases)
      for (final tried in item['sides'] as List)
        if (tried['side'] == side)
          for (final check in tried['checks'] as List)
            if (check['result'] == result) check,
  ].length;
  return {
    'id': 'compared',
    'at': '2026-12-27T10:00:00.000Z',
    'kind': kind,
    'status': status,
    'sides': [
      for (final (index, side) in sides.indexed)
        <String, dynamic>{
          ...side,
          'right': count(index, 'right'),
          'wrong': count(index, 'wrong'),
          'notThere': count(index, 'not ready'),
          'outOfReach': count(index, 'out of reach'),
          'toReview': count(index, 'to review'),
          'better': 0,
        },
    ],
    'differs': ['ranking'],
    'cause': 'ranking',
    'chance': false,
    'cases': cases,
    'counted': cases.fold(
      0,
      (sum, item) => sum + (item['counted'] as List).length,
    ),
    'unjudged': count(0, 'to review') + count(1, 'to review'),
    'outdated': 0,
    'leftOut': <String, dynamic>{},
    'lacks': <String, dynamic>{},
    'removed': 0,
  };
}

/// What a try found for one check, which expects 20 mm and not 18 mm.
Json foundFor(String check, String gave) => {
  'id': check,
  'question': {'text': 'The question of $check', 'projectId': 'hand'},
  'expects': value('new', '20 mm', '2026-12-27T10:00:08.000Z'),
  'forbids': [value('old', '18 mm', '2026-12-01T09:00:00.000Z')],
  'retrieved': [
    {'key': 'housing', 'content': gave, 'projectId': 'hand'},
  ],
  'given': [
    {'key': 'housing', 'content': gave, 'projectId': 'hand'},
  ],
};

/// A press of Tab until [there] has the focus, as without a mouse.
Future<void> tabTo(WidgetTester tester, Finder there) async {
  bool reached() {
    final focus = FocusManager.instance.primaryFocus?.context;
    return focus != null &&
        there.evaluate().isNotEmpty &&
        (focus == there.evaluate().first ||
            find
                .ancestor(
                  of: find.byElementPredicate((element) => element == focus),
                  matching: there,
                )
                .evaluate()
                .isNotEmpty);
  }

  for (var i = 0; i < 60 && !reached(); i++) {
    await tester.sendKeyEvent(LogicalKeyboardKey.tab);
    await tester.pump();
  }
  expect(reached(), isTrue, reason: '$there');
}

/// The button with this text, of whichever kind.
Finder button(String label) => find.ancestor(
  of: find.text(label),
  matching: find.bySubtype<ButtonStyleButton>(),
);
