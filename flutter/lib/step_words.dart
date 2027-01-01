// What a step says to the user. The words for a tool, its arguments and its
// result are chosen here, and only here; the step widgets get words. Relay
// words its own tools and its built-in Browser and Files. It has no words of
// its own for any other app: those steps use what the app itself sent.
import 'dart:convert';

import 'package:flutter/widgets.dart' show StringCharacters;

import 'relay_records.dart';
import 'response_turns.dart';

/// What a step worked with, which its icon shows.
enum StepKind { app, web, files, memory, project, chats, other }

/// The names steps use for what they call: the apps', and what an app said of
/// each of its operations when the agent discovered them in this chat.
class StepNames {
  StepNames(List<WorkspaceApp> apps, List<ToolRecord> tools)
    : _apps = {for (final app in apps) app.id: app.name} {
    for (final tool in tools) {
      if (tool case ToolRecord(
        name: 'app_discover',
        input: {'appId': final String app},
        output: {'operations': final List<Object?> operations},
      )) {
        for (final operation in operations) {
          if (operation case {
            'name': final String name,
            'description': final String description,
          }) {
            _operations[(app, name)] = description;
          }
        }
      }
    }
  }
  final Map<String, String> _apps;
  final _operations = <(String, String), String>{};

  String app(String id) => _apps[id] ?? id;

  /// The first sentence of the operation's description, or its own name.
  String operation(String app, String name) {
    final text = _operations[(app, name)]?.trim() ?? '';
    return text.isEmpty ? name : text.split(RegExp(r'(?<=[.!?])\s')).first;
  }
}

/// A step in words: "[verb] [object]", and [result] below it.
class StepWords {
  const StepWords({
    required this.kind,
    required this.verb,
    required this.object,
    required this.result,
    required this.facts,
    this.appId,
    this.problem = false,
  });
  final StepKind kind;

  /// The app whose own icon stands for the step, with [StepKind.app].
  final String? appId;
  final String verb, object, result;

  /// What it was given and got back, by name.
  final List<(String, String)> facts;

  /// It failed, or did only a part of what it should.
  final bool problem;
}

/// What one recorded step did, in words for the user. Never throws: a tool,
/// or a shape of its records, that is not known here gets general words.
StepWords describeStep(TurnStep step, StepNames names) {
  final tool = step.tool;
  final input = _map(tool?.input);
  final output = _map(tool?.output);
  final appId =
      _text(input['appId']) ??
      // A look at the screen names its app only in its result.
      _text(_map(output['data'])['appId']) ??
      step.command?.appId ??
      _text(step.command?.source?['appId']);
  final said = _say(step, names, appId, input, output);
  final error = step.command?.error ?? _text(output['error']);
  final failed = step.status == StepStatus.failed;
  final progress = _text(tool?.progress?.lastOrNull?['message']);
  return StepWords(
    kind: said.kind,
    appId: said.kind == StepKind.app ? appId : null,
    verb: switch (step.status) {
      StepStatus.running || StepStatus.stopped => said.now,
      StepStatus.done => said.did,
      StepStatus.failed => 'Could not ${said.base}',
    },
    object: said.object,
    result: switch (step.status) {
      StepStatus.running => progress ?? 'Waiting for a result',
      StepStatus.stopped => 'Stopped before it finished',
      StepStatus.failed when step.command?.status == 'stale' =>
        'The view had changed meanwhile',
      StepStatus.failed => error ?? 'It gave no reason',
      StepStatus.done => said.result ?? 'Done',
    },
    facts: [
      if (appId != null) ('App', names.app(appId)),
      ..._given(input, foreign: said.kind == StepKind.app),
      if (step.status == StepStatus.done) ?_got(output),
      if (failed && error != null) ('Error', error),
    ],
    problem: failed || step.status == StepStatus.done && said.partly,
  );
}

/// What a running [turn] does while none of its steps runs.
String betweenSteps(ResponseTurn turn) => turn.writing ? 'Working' : 'Thinking';

/// What Relay does now, in one line for where no steps show: the running step
/// with the app's progress message, or that Relay thinks or writes.
String workingWords(List<WorkspaceApp> apps, ConversationSnapshot? snapshot) {
  final turn = snapshot == null ? null : responseTurns(snapshot).lastOrNull;
  if (turn == null || !turn.running) return 'Thinking';
  final step = turn.steps
      .where((step) => step.status == StepStatus.running)
      .lastOrNull;
  if (step == null) return betweenSteps(turn);
  final words = describeStep(step, StepNames(apps, snapshot!.tools));
  final progress = _text(step.tool?.progress?.lastOrNull?['message']);
  return ['${words.verb} ${words.object}', ?progress].join(': ');
}

/// The words of one kind of step: what it does now, did, and "could not" do.
class _Said {
  const _Said(
    this.kind,
    this.now,
    this.did,
    this.base,
    this.object, [
    this.result,
    this.partly = false,
  ]);
  final StepKind kind;
  final String now, did, base, object;
  final String? result;
  final bool partly;
}

_Said _say(
  TurnStep step,
  StepNames names,
  String? appId,
  Json input,
  Json output,
) {
  final app = appId == null ? 'an app' : names.app(appId);
  final kind = switch (appId) {
    WorkspaceApp.browserId => StepKind.web,
    'files' => StepKind.files,
    _ => StepKind.app,
  };
  switch (step.tool?.name) {
    case 'app_call':
      final operation = _text(input['operation']) ?? '';
      final arguments = _map(input['arguments']);
      final data = _map(output['data']);
      return switch (kind) {
            StepKind.web => _browser(operation, arguments, data),
            StepKind.files => _files(operation, arguments, data),
            _ => null,
          } ??
          // The app's own last words on the call, or what it says of the
          // operation: Relay does not know what the call means.
          _Said(
            kind,
            'Using',
            'Used',
            'use',
            app,
            _text(step.tool?.progress?.lastOrNull?['message']) ??
                (appId == null ? null : names.operation(appId, operation)),
          );
    case 'app_discover':
      return _Said(
        kind,
        'Checking',
        'Checked',
        'check',
        'what $app can do',
        _count(output['operations'], 'operation'),
      );
    case 'app_screen':
      return _Said(
        appId == null ? StepKind.other : kind,
        'Looking at',
        'Looked at',
        'look at',
        'the screen',
        '1 picture of $app',
      );
    case 'app_search':
      return _Said(
        kind,
        'Searching $app for',
        'Searched $app for',
        'search $app for',
        _text(input['query']) ?? 'everything',
        _count(step.tool?.output, 'result'),
      );
    case 'app_read':
      return _Said(
        kind,
        'Reading',
        'Read',
        'read',
        _text(_map(output['source'])['title']) ?? 'a record in $app',
        _count(output['sections'], 'section'),
      );
    case 'app_present' || 'app_navigate' || null:
      return _shown(step, kind, app, input);
    case 'history_search':
      return _Said(
        StepKind.chats,
        'Searching earlier chats for',
        'Searched earlier chats for',
        'search earlier chats for',
        _text(input['query']) ?? 'this question',
        _count(step.tool?.output, 'message'),
      );
    case 'history_read':
      return _Said(
        StepKind.chats,
        'Reading',
        'Read',
        'read',
        _text(_map(output['conversation'])['title']) ?? 'an earlier chat',
        _count(output['messages'], 'message'),
      );
    case 'memory_search':
      final found = step.tool?.output;
      return _Said(
        StepKind.memory,
        'Checking memory for',
        'Checked memory for',
        'check memory for',
        _text(input['query']) ?? 'this question',
        switch (found) {
          [] => 'Nothing saved about it',
          [{'content': final String only}] => '1 match: ${_short(only, 120)}',
          _ => _count(found, 'match', 'matches'),
        },
      );
    case 'memory_save':
      if (output['proposalId'] != null) {
        return _Said(
          StepKind.memory,
          'Suggesting',
          'Suggested',
          'suggest',
          _text(input['content']) ?? 'a memory change',
          switch (output['decision']) {
            'approved' => 'You approved this change',
            'dismissed' => 'You dismissed this change',
            _ => 'Suggested for your review',
          },
        );
      }
      final project = _text(output['projectName']);
      return _Said(
        StepKind.memory,
        'Remembering',
        'Remembered',
        'remember',
        _text(input['content']) ?? 'a value',
        project == null ? 'Saved in memory' : 'Saved in $project',
      );
    case 'memory_forget':
      return const _Said(
        StepKind.memory,
        'Forgetting',
        'Forgot',
        'forget',
        'a memory',
      );
    case 'project_use':
      return _Said(
        StepKind.project,
        'Choosing',
        'Chose',
        'choose',
        _text(input['project']) ?? 'a project',
        'The project of this question',
      );
    case 'project_read':
      return _Said(
        StepKind.project,
        'Reading',
        'Read',
        'read',
        _text(input['project']) ?? 'another project',
        'Its page and memories',
      );
    case 'project_page_suggest':
      return const _Said(
        StepKind.project,
        'Suggesting a change to',
        'Suggested a change to',
        'suggest a change to',
        'the project’s page',
        'Only you can accept it',
      );
    case 'answer_wrong':
      return const _Said(
        StepKind.chats,
        'Marking',
        'Marked',
        'mark',
        'an earlier answer as wrong',
      );
    case 'checkpoint_save':
      return const _Said(
        StepKind.chats,
        'Saving',
        'Saved',
        'save',
        'the task’s state',
        'At the top of this chat',
      );
    case final name:
      return _Said(
        StepKind.other,
        'Using',
        'Used',
        'use',
        name.replaceAll('_', ' '),
      );
  }
}

_Said? _browser(String operation, Json arguments, Json data) {
  final title = _text(data['title']);
  _Said read(String object, String? result) =>
      _Said(StepKind.web, 'Reading', 'Read', 'read', object, result);
  switch (operation) {
    case 'browser.read':
      final links = data['links'];
      return read(
        title ?? 'the page',
        _joined([
          _characters(data['text']),
          if (links is List && links.isNotEmpty) _count(links, 'link'),
        ]),
      );
    case 'browser.transcript':
      return read(
        title == null ? 'the transcript' : 'the transcript of $title',
        _characters(data['text']),
      );
    case 'browser.form':
      final fields = data['fields'];
      return read('the form', _named(fields, 'field', 'label'));
    case 'browser.fill':
      final asked = arguments['fields'];
      final total = asked is List ? asked.length : 0;
      final filled = data['filled'] is num ? data['filled'] as num : total;
      final refused = total - filled;
      return _Said(
        StepKind.web,
        'Filling',
        'Filled',
        'fill',
        refused > 0
            ? '$filled of $total form fields'
            : total == 1
            ? '1 form field'
            : '$total form fields',
        [
          if (refused > 0)
            '$refused ${refused == 1 ? 'was' : 'were'} not filled.',
          data['pageSubmitted'] == true
              ? 'The page sent the form'
              : 'Not submitted',
        ].join(' '),
        refused > 0,
      );
    case 'browser.copyImage':
      return _Said(
        StepKind.web,
        'Copying',
        'Copied',
        'copy',
        _text(data['name']) ?? 'an image',
        'Shown in this chat',
      );
    case 'browser.open':
      return _Said(
        StepKind.web,
        'Preparing',
        'Prepared',
        'prepare',
        _site(arguments['url']) ?? 'a page',
        'Ready to open',
      );
    case 'browser.search':
      final queries = arguments['queries'];
      return _Said(
        StepKind.web,
        'Searching the web for',
        'Searched the web for',
        'search the web for',
        (queries is List ? _text(queries.firstOrNull) : _text(queries)) ??
            _text(arguments['objective']) ??
            'this question',
        _count(data['results'], 'page found', 'pages found'),
      );
    case 'browser.readUrl':
      return read(
        title ?? _site(arguments['url']) ?? 'a web page',
        _characters(data['text']),
      );
  }
  return null;
}

_Said? _files(String operation, Json arguments, Json data) {
  final path = _text(arguments['path']);
  switch (operation) {
    case 'files.list':
      return _Said(
        StepKind.files,
        'Listing',
        'Listed',
        'list',
        path == null ? 'your shared folders' : _name(path),
        path == null
            ? _count(data['folders'], 'folder')
            : _count(data['entries'], 'item'),
      );
    case 'files.search':
      return _Said(
        StepKind.files,
        'Searching your files for',
        'Searched your files for',
        'search your files for',
        _text(arguments['query']) ?? 'this question',
        _named(data['matches'], 'file', 'path'),
      );
    case 'files.read':
      final whole =
          data['nextOffset'] == null && (arguments['offset'] ?? 0) == 0;
      final read = _characters(data['text']);
      return _Said(
        StepKind.files,
        'Reading',
        'Read',
        'read',
        path == null ? 'a file' : _name(path),
        read == null ? null : '$read, ${whole ? 'the whole file' : 'a part'}',
      );
  }
  return null;
}

/// A view that Relay opened or pointed at on the user's screen.
_Said _shown(TurnStep step, StepKind kind, String app, Json input) {
  final command = step.command;
  final intent = command?.intent ?? _map(input['intent']);
  if (kind == StepKind.web) {
    if (_map(intent['state'])['url'] == null && intent['explanation'] != null) {
      return const _Said(
        StepKind.web,
        'Showing',
        'Showed',
        'show',
        'a comment',
        'On the current page',
      );
    }
    return _Said(
      kind,
      'Opening',
      'Opened',
      'open',
      _site(_map(intent['state'])['url']) ?? 'a page',
      'Shown in the Browser',
    );
  }
  final title = _text((command?.source ?? _map(intent['source']))['title']);
  final marked =
      command?.highlightIds ?? intent['targetIds'] ?? input['highlightIds'];
  if (marked is List && marked.isNotEmpty) {
    return _Said(
      kind,
      'Highlighting',
      'Highlighted',
      'highlight',
      _count(marked, 'place')!,
      'Shown in ${title ?? app}',
    );
  }
  return _Said(
    kind,
    'Opening',
    'Opened',
    'open',
    title ?? app,
    'Shown in $app',
  );
}

/// Names for Relay's own arguments, and Browser's and Files', whose own would
/// say nothing to the user. An empty one is an id or a check between programs
/// and is left out.
const _factNames = {
  'appId': '',
  'sessionId': '',
  'tabId': '',
  'token': '',
  'imageId': '',
  'id': '',
  'key': '',
  'version': '',
  'revision': '',
  'resourceId': '',
  'viewId': 'View',
  'targetIds': 'Targets',
  'highlightIds': 'Targets',
  'objective': 'Goal',
  'url': 'Address',
};

/// What Relay's [input] gave that a person can read. In a call to another app
/// ([foreign]), what Relay only passes on is that app's own.
List<(String, String)> _given(Json input, {required bool foreign}) => [
  for (final MapEntry(:key, :value) in input.entries)
    if (value is Map && foreign && const {'arguments', 'state'}.contains(key))
      ..._appsOwn(_map(value))
    else if (value is Map)
      ..._given(_map(value), foreign: foreign)
    else if (_plain(value) case final text? when _factNames[key] != '')
      (_factNames[key] ?? _spaced(key), text),
];

/// Another app's arguments, all of them, by the app's own names: "From x" for
/// x within from.
List<(String, String)> _appsOwn(Json values, [String within = '']) => [
  for (final MapEntry(:key, :value) in values.entries)
    if (value is Map && value.isNotEmpty)
      ..._appsOwn(_map(value), '$within$key ')
    else
      (
        _spaced('$within$key'),
        switch (value) {
          null || '' || [] || Map() => 'Empty',
          _ => _plain(value) ?? _short(jsonEncode(value), 400),
        },
      ),
];

(String, String)? _got(Json output) {
  final data = output['data'];
  final text = _text(data is Map ? data['text'] : output['text']);
  return text == null ? null : ('Got back', '“${_short(text, 200)}”');
}

String? _plain(Object? value) => switch (value) {
  final String text when text.trim().isNotEmpty => _short(text, 400),
  num() => '$value',
  true => 'Yes',
  false => 'No',
  final List<Object?> items
      when items.isNotEmpty &&
          items.every((item) => item is String || item is num) =>
    _short(items.join(', '), 400),
  _ => null,
};

Json _map(Object? value) => value is Map<String, dynamic> ? value : const {};

String? _text(Object? value) =>
    value is String && value.trim().isNotEmpty ? value.trim() : null;

String _short(String text, int most) {
  final line = text.trim().replaceAll(RegExp(r'\s+'), ' ');
  return line.characters.length <= most
      ? line
      : '${line.characters.take(most)}…';
}

/// "3 items" for a list; null for anything else.
String? _count(Object? list, String one, [String? many]) => list is! List
    ? null
    : '${list.isEmpty ? 'No' : list.length} '
          '${list.length == 1 ? one : many ?? '${one}s'}';

/// "2 files: a.md, b.pdf", naming at most four.
String? _named(Object? list, String one, String key) {
  final count = _count(list, one);
  if (count == null) return null;
  final names = [
    for (final item in list! as List)
      if (_text(_map(item)[key]) case final name?)
        key == 'path' ? _name(name) : name,
  ];
  return names.isEmpty
      ? count
      : '$count: ${names.take(4).join(', ')}${names.length > 4 ? '…' : ''}';
}

String? _joined(List<String?> parts) {
  final known = parts.nonNulls;
  return known.isEmpty ? null : known.join(' and ');
}

/// "1,840 characters of text".
String? _characters(Object? text) => text is! String
    ? null
    : text.isEmpty
    ? 'No text'
    : '${'${text.length}'.replaceAllMapped(RegExp(r'\B(?=(\d{3})+$)'), (_) => ',')} characters of text';

String _name(String path) =>
    path.split('/').where((part) => part.isNotEmpty).lastOrNull ?? path;

String? _site(Object? address) {
  final uri = Uri.tryParse(_text(address) ?? '');
  return uri == null || uri.host.isEmpty ? null : uri.host;
}

/// "sectionId" or "section_id" as "Section id".
String _spaced(String key) {
  final words = key
      .replaceAllMapped(RegExp('[A-Z]'), (m) => ' ${m[0]!.toLowerCase()}')
      .replaceAll(RegExp(r'[_\-.\s]+'), ' ')
      .trim();
  return words.isEmpty ? key : words[0].toUpperCase() + words.substring(1);
}
