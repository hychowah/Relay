// What a conversation's records say, turn by turn: each question with its run,
// the steps Relay took and the sources it used. It draws nothing.
import 'dart:convert';

import 'relay_records.dart';

/// How a step stands. A step is [stopped] when its reply ended around it, by
/// the user or by Relay, so that its error says nothing about the step itself.
enum StepStatus { running, done, failed, stopped }

/// One thing Relay did in a reply: a tool call, with the view command it made
/// if it made one, or a view command whose call is not recorded.
class TurnStep {
  const TurnStep(this.status, this.tool, this.command)
    : assert(tool != null || command != null);
  final StepStatus status;
  final ToolRecord? tool;
  final ViewCommand? command;

  /// Tells this step from every other in the conversation.
  String get id => tool?.id ?? command?.id ?? '${tool!.runId} ${tool!.name}';
}

/// A question and everything that answers it. Runs, tools and commands are in
/// the order they were recorded.
class ResponseTurn {
  final messages = <ChatMessage>[];
  final runs = <ConversationRun>[];
  final tools = <ToolRecord>[];
  final commands = <ViewCommand>[];

  /// Tells this turn from every other in the conversation, also as it grows.
  String get id => messages.first.id ?? messages.first.createdAt ?? '';

  /// What the user asked; null for a reply kept without its question.
  ChatMessage? get question =>
      messages.where((m) => m.role == 'user').firstOrNull;

  /// The newest run; an old conversation may have several for one question.
  ConversationRun? get run => runs.lastOrNull;
  bool get running => run?.status == 'running';

  /// The last reply message, once the run has ended.
  ChatMessage? get answer =>
      running ? null : messages.where((m) => m.role != 'user').lastOrNull;

  /// All the reply text, as it reads in the chat.
  String get replyText =>
      messages.where((m) => m.role != 'user').map((m) => m.text).join('\n\n');

  /// Whether Relay wrote reply text after its last step began.
  bool get writing {
    final at = tools.lastOrNull?.createdAt ?? '';
    return messages.any(
      (m) => m.role != 'user' && (m.createdAt ?? '').compareTo(at) > 0,
    );
  }

  late final List<TurnStep> steps = _steps();

  List<TurnStep> _steps() {
    final ends = {for (final run in runs) run.id: run.status};
    final free = {for (final command in commands) command.id: command};
    final made = <ToolRecord, ViewCommand>{};
    final shows = tools
        .where((t) => t.name == 'app_present' || t.name == 'app_navigate')
        .toList();
    // A finished call's result is its command. One that still waits for its
    // command, or was cut off, has no result to name it: it is the run's
    // command that no other call named.
    for (final tool in shows) {
      if (tool.output case {'id': final String id}) {
        if (free.remove(id) case final command?) made[tool] = command;
      }
    }
    for (final tool in shows) {
      if (made.containsKey(tool) || tool.output is Map && !_cut(tool, ends)) {
        continue;
      }
      final command = free.values
          .where((c) => c.runId == tool.runId)
          .firstOrNull;
      if (command != null) made[tool] = free.remove(command.id)!;
    }
    return [
      for (final tool in tools)
        TurnStep(_state(tool, made[tool], ends), tool, made[tool]),
      for (final command in free.values)
        TurnStep(_commandState(command, ends), null, command),
    ];
  }

  StepStatus _state(
    ToolRecord tool,
    ViewCommand? command,
    Map<String, String> ends,
  ) {
    if (tool.status == 'running') {
      return ends[tool.runId] == 'running'
          ? StepStatus.running
          : StepStatus.stopped;
    }
    if (tool.output case {'error': String()}) {
      return _cut(tool, ends) ? StepStatus.stopped : StepStatus.failed;
    }
    return command == null ? StepStatus.done : _commandState(command, ends);
  }

  static StepStatus _commandState(
    ViewCommand command,
    Map<String, String> ends,
  ) => switch (command.status) {
    'applied' => StepStatus.done,
    'pending' when ends[command.runId] == 'running' => StepStatus.running,
    'pending' => StepStatus.stopped,
    _ => StepStatus.failed,
  };

  /// Whether [tool] got its error because its run was ended around it. Read
  /// from where the call stands, as each kind of call words that error in its
  /// own way: the run was ended, in the model step that made the call, and no
  /// reply text came after it.
  bool _cut(ToolRecord tool, Map<String, String> ends) {
    if (!const ['cancelled', 'interrupted'].contains(ends[tool.runId])) {
      return false;
    }
    final last = tools.lastWhere((t) => t.runId == tool.runId);
    return (identical(tool, last) ||
            tool.step != null && tool.step == last.step) &&
        !writing;
  }
}

/// The conversation's turns, oldest first.
List<ResponseTurn> responseTurns(ConversationSnapshot snapshot) {
  final turns = <ResponseTurn>[];
  for (final message in snapshot.messages) {
    if (message.role == 'user' || turns.isEmpty) turns.add(ResponseTurn());
    turns.last.messages.add(message);
  }
  final runTurns = <String, ResponseTurn>{};
  for (final run in snapshot.runs) {
    if (turns.isEmpty) break;
    final turn =
        turns
            .where(
              (turn) =>
                  (turn.messages.first.createdAt ?? '').compareTo(
                    run.startedAt ?? '',
                  ) <=
                  0,
            )
            .lastOrNull ??
        turns.first;
    turn.runs.add(run);
    runTurns[run.id] = turn;
  }
  for (final tool in snapshot.tools) {
    runTurns[tool.runId]?.tools.add(tool);
  }
  for (final command in snapshot.commands) {
    runTurns[command.runId]?.commands.add(command);
  }
  return turns;
}

/// The saved evidence [tools] returned, each source once.
List<Json> responseSources(List<ToolRecord> tools) {
  final sources = <String, Json>{};
  for (final tool in tools) {
    final output = tool.output;
    if (output is! Map) continue;
    final found = tool.name == 'app_call'
        ? (output['sources'] as List? ?? [])
        : tool.name == 'app_read' && output['source'] != null
        ? [output['source']]
        : [];
    for (final raw in found) {
      final source = Map<String, dynamic>.from(raw as Map);
      sources[jsonEncode([
            source['appId'],
            source['resourceId'],
            source['revision'],
          ])] =
          source;
    }
  }
  return sources.values.toList();
}

/// The one of [sources] that a link in a reply names, null for any other link.
Json? citedSource(String href, List<Json> sources) {
  final absolute = Uri.tryParse(href);
  if (absolute?.hasScheme == true) {
    return sources
        .where((s) => Uri.tryParse(s['sourceUrl'] as String) == absolute)
        .firstOrNull;
  }
  if (href.startsWith('//')) return null;
  final matches = sources.where((s) {
    if (s['sourceUrl'] == href) return true;
    final uri = Uri.tryParse(s['sourceUrl'] as String);
    if (uri == null) return false;
    return href.startsWith('#/')
        ? '#${uri.fragment}' == href
        : '${uri.path}${uri.hasQuery ? '?${uri.query}' : ''}${uri.hasFragment ? '#${uri.fragment}' : ''}' ==
              href.replaceFirst(RegExp(r'^\./'), '/');
  }).toList();
  return matches.length == 1 ? matches.first : null;
}

/// The places in apps that [tools] gave links to, by the address a reply
/// links to. The newest result with an address decides its view.
Map<String, Json> responseLinks(List<ToolRecord> tools) => {
  for (final tool in tools)
    if ((tool.name, tool.output) case ('app_call', {'links': final List links}))
      for (final link in links.cast<Map>())
        link['href'] as String: Map<String, dynamic>.from(link),
};

/// Where the view commands last showed [source], to open it there again.
Json? sourceFocus(Json source, List<ViewCommand> commands) {
  for (final c in commands.reversed) {
    final presenting = c.kind == 'present';
    final shown = presenting ? c.intent!['source'] : c.source;
    if (c.status != 'applied' ||
        shown == null ||
        ['appId', 'resourceId', 'revision'].any((k) => shown[k] != source[k])) {
      continue;
    }
    final ids = presenting
        ? (c.intent!['targetIds'] ?? c.intent!['highlightIds']) as List?
        : c.highlightIds;
    return {
      'sectionId': presenting ? ids?.firstOrNull : c.sectionId,
      'highlightIds': ids ?? [],
      if (c.viewState != null) 'viewState': c.viewState,
    };
  }
  return null;
}
