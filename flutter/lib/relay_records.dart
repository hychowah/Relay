typedef Json = Map<String, dynamic>;

class WorkspaceApp {
  WorkspaceApp.fromJson(Json json)
    : id = json['id'],
      name = json['name'],
      description = json['description'],
      protocolVersion = json['protocolVersion'],
      reportHandler = json['reportHandler'] == true,
      hasView = json['hasView'] != false,
      canSearch =
          json['capabilities']?['search'] == true ||
          json['protocolVersion'] != 2;
  final String id, name;
  final String? description;
  final int? protocolVersion;
  final bool canSearch, reportHandler;

  /// False for an app with no tab of its own to open, such as Files.
  final bool hasView;
  static const browserId = 'browser';
  bool get isBrowser => id == browserId;
  bool get opensInLibrary => !isBrowser && protocolVersion != 2;
}

/// Whose memories: a project's, a bot's, or with neither the shared ones.
typedef MemoryOwner = ({String? botId, String? projectId});

/// A project as a chat or a run names it.
typedef ProjectName = ({String id, String name});

/// The project in a chat's or a run's record.
ProjectName? _projectIn(Json json) => switch (json) {
  {'projectId': final String id, 'projectName': final String name} => (
    id: id,
    name: name,
  ),
  _ => null,
};

/// A project with the user's page on it, and the whole page suggested in its
/// place while the user has not decided.
class Project {
  Project.fromJson(Json json)
    : id = json['id'],
      name = json['name'],
      version = json['page']['version'],
      page = json['page']['text'],
      suggestionId = json['suggestion']?['id'],
      suggestion = json['suggestion']?['text'],
      takesOutForgotten =
          json['suggestion'] != null &&
          json['suggestion']['conversationId'] == null;
  final String id, name, page;

  /// The page's version, 0 while it is not written. A save names the one it
  /// changes, so that it never replaces a newer page unseen.
  final int version;
  final String? suggestionId, suggestion;

  /// Whether Relay made the suggestion, to take out what the user forgot. The
  /// agent makes every other.
  final bool takesOutForgotten;
}

class Conversation {
  Conversation.fromJson(Json json)
    : id = json['id'],
      title = json['title'],
      botId = json['botId'],
      project = _projectIn(json),
      reasoningEffort = json['reasoningEffort'],
      createdAt = json['createdAt'],
      trashedAt = json['trashedAt'],
      pinned = json['pinned'] == true;
  final String id;
  final String? title, botId, reasoningEffort, createdAt, trashedAt;

  /// The project the user chose for all of it; null when Relay chooses one for
  /// each message.
  final ProjectName? project;

  /// Kept from auto-clean and listed first.
  final bool pinned;
}

class ChatMessage {
  ChatMessage.fromJson(Json json)
    : id = json['id'],
      role = json['role'],
      text = json['text'] ?? '',
      createdAt = json['createdAt'],
      hasCapture = json['hasCapture'] == true,
      context = json['context'],
      appContext = json['appContext'];
  final String role, text;
  final bool hasCapture;
  final String? id, createdAt;

  /// The saved source the user looked at, and the page, as they were sent.
  final Json? context, appContext;

  /// The app of the page that went with the message.
  String? get appId => appContext?['appId'] as String?;
}

class ConversationRun {
  ConversationRun.fromJson(Json json)
    : id = json['id'],
      status = json['status'],
      startedAt = json['startedAt'],
      error = json['error'],
      project = _projectIn(json),
      placed = json['projectBy'] != null;
  final String id, status;
  final String? startedAt, error;

  /// The project its question is about.
  final ProjectName? project;

  /// Whether there was a project to put it in, though it may be in none.
  final bool placed;
}

class ToolRecord {
  ToolRecord.fromJson(Json json)
    : id = json['id'],
      runId = json['runId'],
      name = json['name'],
      status = json['status'],
      input = json['input'],
      output = json['output'],
      progress = (json['progress'] as List?)?.cast<Json>(),
      createdAt = json['createdAt'],
      step = json['step'],
      file = json['file'];
  final String? id;
  final String runId, name;
  final String? status, createdAt;

  /// The run's model step that made the call, from 1; null where the server
  /// did not record it.
  final int? step;
  final Object? input, output;
  final List<Json>? progress;

  /// A file the result left in the conversation, `{name, mimeType}`, at
  /// [RelayApi.toolFileUrl].
  final Json? file;
}

class ViewCommand {
  ViewCommand.fromJson(this.json)
    : id = json['id'],
      runId = json['runId'],
      deviceId = json['deviceId'],
      tabId = json['tabId'],
      kind = json['kind'],
      status = json['status'],
      expectedViewToken = json['expectedViewToken'],
      appId = json['appId'],
      error = json['error'],
      intent = json['intent'],
      source = json['source'],
      sectionId = json['sectionId'],
      highlightIds = (json['highlightIds'] as List?)?.cast<String>(),
      viewState = json['viewState'];
  // The page receives the original command, including the app's intent and state.
  final Json json;
  final String id, runId, deviceId, tabId, kind, status;
  final String? expectedViewToken, appId, error, sectionId;
  final Json? intent, source, viewState;
  final List<String>? highlightIds;
}

class ConversationSnapshot {
  ConversationSnapshot.fromJson(Json json)
    : conversation = json['conversation'] == null
          ? null
          : Conversation.fromJson(json['conversation']),
      messages = (json['messages'] as List)
          .cast<Json>()
          .map(ChatMessage.fromJson)
          .toList(),
      runs = ((json['runs'] as List?) ?? [])
          .cast<Json>()
          .map(ConversationRun.fromJson)
          .toList(),
      tools = ((json['tools'] as List?) ?? [])
          .cast<Json>()
          .map(ToolRecord.fromJson)
          .toList(),
      commands = ((json['commands'] as List?) ?? [])
          .cast<Json>()
          .map(ViewCommand.fromJson)
          .toList(),
      forwards = ((json['forwards'] as List?) ?? []).cast<Json>(),
      checkpoint = json['checkpoint'],
      memoryIds = ((json['memoryIds'] as List?) ?? []).cast<String>().toSet(),
      memoryVersions = ((json['memoryVersions'] as Json?) ?? {})
          .cast<String, String>(),
      undoneVersions = ((json['undoneVersions'] as List?) ?? [])
          .cast<String>()
          .toSet(),
      memoryRewrites = ((json['memoryRewrites'] as List?) ?? []).cast<Json>(),
      openSuggestions = ((json['openSuggestions'] as List?) ?? [])
          .cast<String>()
          .toSet(),
      wrongAnswers = {
        for (final mark in ((json['wrongAnswers'] as List?) ?? []).cast<Json>())
          mark['messageId'] as String: mark['note'] as String,
      };
  final Conversation? conversation;
  final List<ChatMessage> messages;
  final List<ConversationRun> runs;
  final List<ToolRecord> tools;
  final List<ViewCommand> commands;
  final List<Json> forwards;
  final Json? checkpoint;

  /// Every memory there is; a saved memory missing here was forgotten.
  final Set<String> memoryIds;

  /// The values saved from this conversation that remain: `stands` or
  /// `replaced`. One missing here was undone or forgotten.
  final Map<String, String> memoryVersions;

  /// The values saved from this conversation that were undone. Relay keeps
  /// them privately, for tests, until the user forgets them for good or
  /// the conversation is deleted.
  final Set<String> undoneVersions;

  /// The project pages suggested here that still wait for the user.
  final Set<String> openSuggestions;

  /// Pending changes grouped by the run that proposed them.
  final List<Json> memoryRewrites;

  /// The note of each answer marked wrong, by its message id.
  final Map<String, String> wrongAnswers;
}
