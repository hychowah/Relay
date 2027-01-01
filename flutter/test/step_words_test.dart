import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/response_turns.dart';
import 'package:relay_flutter/step_words.dart';

import 'support/fixture.dart' show apps;

ConversationSnapshot snapshotOf(
  List<Json> tools, {
  String run = 'completed',
  List<Json> commands = const [],
  bool answered = false,
}) => ConversationSnapshot.fromJson({
  'messages': [
    {
      'id': 'ask',
      'role': 'user',
      'text': 'Ask',
      'createdAt': '2026-12-09T08:00:00Z',
    },
    if (answered)
      {
        'id': 'answer',
        'role': 'assistant',
        'text': 'Answer',
        'createdAt': '2026-12-09T08:00:59Z',
      },
  ],
  'runs': [
    {'id': 'run', 'status': run, 'startedAt': '2026-12-09T08:00:00Z'},
  ],
  'tools': [
    for (final (index, tool) in tools.indexed)
      {
        'id': 'tool$index',
        'runId': 'run',
        'status': 'completed',
        'createdAt': '2026-12-09T08:00:0${index + 1}Z',
        ...tool,
      },
  ],
  'commands': [
    for (final command in commands)
      {'runId': 'run', 'deviceId': 'd', 'tabId': 't', ...command},
  ],
});

/// The steps of a reply with [tools] and [commands], in words.
List<(StepStatus, StepWords)> words(
  List<Json> tools, {
  String run = 'completed',
  List<Json> commands = const [],
  bool answered = false,
}) {
  final snapshot = snapshotOf(
    tools,
    run: run,
    commands: commands,
    answered: answered,
  );
  final names = StepNames([
    for (final app in apps) WorkspaceApp.fromJson(app),
  ], snapshot.tools);
  return [
    for (final step in responseTurns(snapshot).single.steps)
      (step.status, describeStep(step, names)),
  ];
}

String line(StepWords words) =>
    '${words.verb} ${words.object} | ${words.result}';

Json call(String app, String operation, Json arguments, [Object? data]) => {
  'name': 'app_call',
  'input': {'appId': app, 'operation': operation, 'arguments': arguments},
  if (data != null) 'output': {'data': data},
};

void main() {
  test('A proposed memory is described as a suggestion until approved', () {
    final step = words([
      {
        'name': 'memory_save',
        'input': {'content': 'Use the new editor.'},
        'output': {'proposalId': 'p'},
      },
    ]).single;
    expect(
      line(step.$2),
      'Suggested Use the new editor. | Suggested for your review',
    );
  });

  test("Relay's own tools, Browser and Files say what they did", () {
    final steps = words([
      call(
        'browser',
        'browser.read',
        {'tabId': 'secret-id'},
        {
          'title': 'Standing desk',
          'text': 'x' * 1840,
          'links': [1, 2],
        },
      ),
      call(
        'browser',
        'browser.search',
        {
          'objective': 'Find the load rating',
          'queries': ['desk load rating'],
        },
        {
          'results': [1, 2, 3],
        },
      ),
      call(
        'browser',
        'browser.fill',
        {
          'token': 'secret-token',
          'fields': [1, 2, 3, 4],
        },
        {'filled': 3},
      ),
      call(
        'files',
        'files.search',
        {'query': 'desk clearance'},
        {
          'matches': [
            {'path': '/home/you/room-notes.md'},
            {'path': '/home/you/plan.pdf'},
          ],
        },
      ),
      call(
        'files',
        'files.read',
        {'path': '/n/room-notes.md'},
        {'text': 'x' * 640},
      ),
      {
        'name': 'memory_search',
        'input': {'query': 'desk size'},
        'output': [],
      },
      {
        'name': 'memory_search',
        'input': {'query': 'desk depth'},
        'output': [
          {'content': 'Desk depth limit 80 cm'},
        ],
      },
      {'name': 'some_new_tool', 'input': 'not a map', 'output': 7},
    ]);
    expect(steps.map((s) => line(s.$2)), [
      'Read Standing desk | 1,840 characters of text and 2 links',
      'Searched the web for desk load rating | 3 pages found',
      'Filled 3 of 4 form fields | 1 was not filled. Not submitted',
      'Searched your files for desk clearance | 2 files: room-notes.md, plan.pdf',
      'Read room-notes.md | 640 characters of text, the whole file',
      'Checked memory for desk size | Nothing saved about it',
      'Checked memory for desk depth | 1 match: Desk depth limit 80 cm',
      'Used some new tool | Done',
    ]);
    expect(steps[2].$2.problem, isTrue);
    final facts = '${[for (final s in steps) s.$2.facts]}';
    expect(facts, isNot(contains('secret')));
    expect(steps[1].$2.facts, contains(('Goal', 'Find the load rating')));
  });

  test('a connected app is worded by what it sent, never by Relay', () {
    Json inspect(Json more) => {
      ...call('room-layout', 'layout.inspect', {'zone': 'work'}, {'count': 2}),
      ...more,
    };
    const progress = {
      'progress': [
        {'message': 'Inspecting the work zone'},
      ],
    };
    final discover = {
      'name': 'app_discover',
      'input': {'appId': 'room-layout'},
      'output': {
        'operations': [
          {
            'name': 'layout.inspect',
            'description': 'Inspect a room zone. Use it first.',
          },
        ],
      },
    };
    expect(words([inspect(progress), inspect({})]).map((s) => line(s.$2)), [
      'Used Room layout | Inspecting the work zone',
      'Used Room layout | layout.inspect',
    ]);
    final steps = words([discover, inspect({})]);
    expect(steps.map((s) => line(s.$2)), [
      'Checked what Room layout can do | 1 operation',
      'Used Room layout | Inspect a room zone.',
    ]);
    expect(steps.last.$2.appId, 'room-layout');
    expect(steps.last.$2.facts, [
      ('App', 'Room layout'),
      ('Operation', 'layout.inspect'),
      ('Zone', 'work'),
    ]);
    final running = words([
      inspect({'status': 'running', 'output': null}),
      inspect({'status': 'running', 'output': null, ...progress}),
    ], run: 'running');
    expect(running.map((s) => line(s.$2)), [
      'Using Room layout | Waiting for a result',
      'Using Room layout | Inspecting the work zone',
    ]);
  });

  test("a connected app's arguments all show, under its own names", () {
    const arguments = {
      'id': 'desk',
      'token': 'oak',
      'url': 'https://room.example',
      'from': <String, dynamic>{'x': 1},
      'to': <String, dynamic>{'x': 2},
      'points': [
        {'x': 3},
      ],
      'note': '',
    };
    const shown = [
      ('Id', 'desk'),
      ('Token', 'oak'),
      ('Url', 'https://room.example'),
      ('From x', '1'),
      ('To x', '2'),
      ('Points', '[{"x":3}]'),
      ('Note', 'Empty'),
    ];
    final steps = words([
      call('room-layout', 'layout.move', arguments),
      {
        'name': 'app_present',
        'input': {
          'appId': 'room-layout',
          'intent': <String, dynamic>{'viewId': 'room', 'state': arguments},
        },
      },
    ]);
    expect(steps.first.$2.facts.skip(2), shown);
    expect(steps.last.$2.facts.skip(1), [('View', 'room'), ...shown]);
  });

  test('a Browser comment does not claim that a page opened', () {
    final steps = words(
      [],
      commands: [
        for (final open in [false, true])
          {
            'id': 'show-$open',
            'kind': 'present',
            'status': 'applied',
            'appId': 'browser',
            'intent': {
              'viewId': 'browser',
              'explanation': 'The guide shows the layout.',
              if (open) 'state': {'url': 'https://example.test/guide'},
            },
          },
      ],
    );
    expect(steps.map((s) => line(s.$2)), [
      'Showed a comment | On the current page',
      'Opened example.test | Shown in the Browser',
    ]);
  });

  test('a view command and the call that made it are one step', () {
    Json present(String id, String status, [String? error]) => {
      'id': id,
      'kind': 'present',
      'status': status,
      'appId': 'room-layout',
      'error': ?error,
      'intent': {
        'viewId': 'room',
        'targetIds': ['desk', 'lamp'],
      },
    };
    Json tool(Json? command) => {
      'name': 'app_present',
      'input': {'appId': 'room-layout'},
      'status': command == null ? 'running' : 'completed',
      'output': command,
    };
    final shown = present('a', 'applied'), stale = present('b', 'stale');
    final failed = present('c', 'failed', 'No such zone.');
    final waiting = present('d', 'pending');
    final steps = words(
      [tool(shown), tool(stale), tool(failed), tool(null)],
      commands: [shown, stale, failed, waiting],
      run: 'running',
    );
    expect(steps.map((s) => line(s.$2)), [
      'Highlighted 2 places | Shown in Room layout',
      'Could not highlight 2 places | The view had changed meanwhile',
      'Could not highlight 2 places | No such zone.',
      'Highlighting 2 places | Waiting for a result',
    ]);
    // An older record has the command alone.
    final alone = words([], commands: [shown]);
    expect(line(alone.single.$2), startsWith('Highlighted 2 places'));
  });

  test('only the step that a stop cut off reads as stopped', () {
    final tools = [
      {
        ...call('files', 'files.read', {'path': '/a.md'}),
        'output': {'error': 'This path does not exist.'},
        'step': 1,
      },
      // Each kind of call words the same stop in its own way.
      {
        ...call('files', 'files.search', {'query': 'desk'}),
        'output': {'error': 'The search was cancelled.'},
        'step': 2,
      },
      {
        ...call('room-layout', 'layout.inspect', {}),
        'output': {'error': 'This operation was aborted'},
        'step': 2,
      },
    ];
    List<StepStatus> states(String run, {bool answered = false}) => [
      for (final step in words(tools, run: run, answered: answered)) step.$1,
    ];
    const failed = StepStatus.failed, stopped = StepStatus.stopped;
    expect(states('cancelled'), [failed, stopped, stopped]);
    expect(states('interrupted'), [failed, stopped, stopped]);
    expect(states('completed'), [failed, failed, failed]);
    // Stopped while it wrote: its steps had ended before.
    expect(states('cancelled', answered: true), [failed, failed, failed]);
    final cut = words(tools, run: 'cancelled').last.$2;
    expect(line(cut), 'Using Room layout | Stopped before it finished');
    expect(cut.problem, isFalse);
  });

  test('one line says what Relay does now', () {
    String line(List<Json> tools, {String run = 'running'}) => workingWords([
      for (final app in apps) WorkspaceApp.fromJson(app),
    ], snapshotOf(tools, run: run));
    const running = {'status': 'running', 'output': null};
    final inspect = call('room-layout', 'layout.inspect', {});
    expect(line([]), 'Thinking');
    expect(
      line([
        {
          ...call('files', 'files.read', {'path': '/n/room-notes.md'}),
          ...running,
        },
      ]),
      'Reading room-notes.md',
    );
    expect(
      line([
        {...inspect, ...running},
      ]),
      'Using Room layout',
    );
    expect(
      line([
        {
          ...inspect,
          ...running,
          'progress': [
            {'message': 'Inspecting the work zone'},
          ],
        },
      ]),
      'Using Room layout: Inspecting the work zone',
    );
  });
}
