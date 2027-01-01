import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:http/http.dart' as http;

import 'bug_recorder.dart';
import 'relay_records.dart';

export 'bug_recorder.dart';
export 'relay_records.dart';

class RelayApiException implements Exception {
  RelayApiException(this.status, this.message);
  final int status;
  final String message;
  @override
  String toString() => message;
}

/// The Relay service's address, set when the app is built (`RELAY_URL`).
final relayOrigin = Uri.parse(
  const String.fromEnvironment(
    'RELAY_URL',
    defaultValue: 'http://127.0.0.1:3250',
  ),
);

class RelayApi {
  RelayApi(this.origin, {http.Client? client})
    : _client = client ?? http.Client();
  final Uri origin;
  final http.Client _client;
  BugRecorder? recorder;
  Future<T> _request<T>(
    String path, [
    Json? body,
    String? method,
    bool private = false,
  ]) async {
    final text = await _text(path, body, method, private);
    return (text == null ? null : jsonDecode(text)) as T;
  }

  /// The reply's text, or null for a reply with no content. [headers] are
  /// added to the request and [seen] gets the reply before errors are raised.
  Future<String?> _text(
    String path, [
    Json? body,
    String? method,
    bool private = false,
    Map<String, String>? headers,
    void Function(http.Response, String text)? seen,
  ]) async {
    // A recording can be sent to another app. It must not contain other reports.
    final recorder = private || path.startsWith('/api/bug-reports')
        ? null
        : this.recorder;
    final url = origin.resolve(path);
    final request = http.Request(
      method ?? (body == null ? 'GET' : 'POST'),
      url,
    );
    if (headers != null) request.headers.addAll(headers);
    if (body != null) {
      request.headers['Content-Type'] = 'application/json';
      request.body = jsonEncode(body);
    }
    final watch = Stopwatch()..start();
    final http.Response response;
    // Read once: each read of `body` decodes the whole reply again.
    final String text;
    try {
      response = await _client
          .send(request)
          .then(http.Response.fromStream)
          .timeout(const Duration(seconds: 20));
      text = response.body;
    } catch (error) {
      recorder?.exchange(
        request.method,
        path,
        request.body,
        failure: error,
        elapsed: watch.elapsed,
      );
      if (error is TimeoutException) {
        throw RelayApiException(408, 'Relay did not answer in 20 seconds.');
      }
      rethrow;
    }
    recorder?.exchange(
      request.method,
      path,
      request.body,
      status: response.statusCode,
      reply: text,
      elapsed: watch.elapsed,
    );
    seen?.call(response, text);
    if (response.statusCode >= 400) {
      var message = text;
      try {
        final data = jsonDecode(message) as Json;
        message = (data['error'] ?? data['message'] ?? message).toString();
      } on FormatException {
        /* Non-JSON server errors remain readable. */
      }
      throw RelayApiException(response.statusCode, message);
    }
    return response.statusCode == 204 ? null : text;
  }

  Future<({List<WorkspaceApp> apps, Json provider})> config() async {
    final data = await _request<Json>('/api/config');
    return (
      apps: (data['apps'] as List)
          .cast<Json>()
          .map(WorkspaceApp.fromJson)
          .toList(),
      provider: (data['provider'] as Json?) ?? {},
    );
  }

  /// App [id]'s own icon as the service fetched it from the app, a PNG; null
  /// when the app has none or a bad one. Throws when it cannot be read now.
  /// Kept out of bug reports, which hold text.
  Future<Uint8List?> appIcon(String id) async {
    final response = await _client
        .get(origin.resolve('/api/apps/${Uri.encodeComponent(id)}/icon'))
        .timeout(const Duration(seconds: 20));
    if (response.statusCode == 404) return null;
    if (response.statusCode != 200) {
      throw RelayApiException(response.statusCode, 'No app icon now.');
    }
    return response.bodyBytes;
  }

  /// Desktop only. The Browser's ad blocking rules as JSON text, with their
  /// version, for [body] `webkit` (the Mac's), `rules` (Relay's own request
  /// matcher) or `pages` (the page rules), or null while [version] is still
  /// current. Kept out of bug reports: they are megabytes of public lists.
  Future<({String version, String body})?> adBlockRules(
    String body,
    String? version,
  ) async {
    final response = await _client
        .get(
          origin.resolve('/api/ad-block/$body'),
          headers: {if (version != null) 'If-None-Match': '"$version"'},
        )
        .timeout(const Duration(minutes: 2));
    if (response.statusCode == 304) return null;
    if (response.statusCode != 200) {
      throw RelayApiException(response.statusCode, 'No ad blocking rules yet.');
    }
    return (
      version: (response.headers['etag'] ?? '').replaceAll('"', ''),
      body: utf8.decode(response.bodyBytes),
    );
  }

  Future<List<Json>> bots() async =>
      (await _request<List>('/api/bots')).cast<Json>();
  Future<void> saveBot(String? id, Json body) =>
      _request(id == null ? '/api/bots' : '/api/bots/$id', body);

  Future<List<Project>> projects({bool private = false}) async =>
      (await _request<List>(
        '/api/projects',
        null,
        null,
        private,
      )).cast<Json>().map(Project.fromJson).toList();
  Future<Project> saveProject(String? id, String name) async =>
      Project.fromJson(
        await _request(id == null ? '/api/projects' : '/api/projects/$id', {
          'name': name,
        }),
      );

  /// Puts [text] in place of page [version]; a 409 says the page has changed.
  Future<void> savePage(String id, int version, String text) => _request(
    '/api/projects/$id/page',
    {'version': version, 'text': text},
    'PUT',
  );

  /// Makes [suggestion] the page; a 409 says it no longer waits.
  Future<void> acceptSuggestion(String id, String suggestion) =>
      _request('/api/projects/$id/suggestion/$suggestion', {});
  Future<void> dismissSuggestion(String id, String suggestion) =>
      _request('/api/projects/$id/suggestion/$suggestion', null, 'DELETE');
  Future<void> setProject(String conversation, String? project) => _request(
    '/api/conversations/$conversation/project',
    {'projectId': project},
    'PUT',
  );

  /// Puts one reply, with what it saved, in another project or in none.
  Future<void> correctProject(String run, String? project) =>
      _request('/api/runs/$run/project', {'projectId': project}, 'PUT');

  /// Decide exactly the suggestions shown, together. A 409 means the list is stale.
  Future<void> reviewMemories(
    String run,
    List<Json> changes, {
    required bool approve,
  }) => _request(
    '/api/memories/rewrites/$run',
    {'action': approve ? 'approve' : 'dismiss', 'changes': changes},
    'POST',
    true,
  );

  Future<List<Json>> memories(MemoryOwner owner) async =>
      (await _request<List>(switch (owner) {
        (:final String projectId, botId: _) =>
          '/api/memories?projectId=$projectId',
        (:final String botId, projectId: _) => '/api/memories?botId=$botId',
        _ => '/api/memories',
      })).cast<Json>();
  Future<void> saveMemory(String? id, Json body) =>
      _request(id == null ? '/api/memories' : '/api/memories/$id', body);
  Future<void> forgetMemory(String id) =>
      _request('/api/memories/$id', null, 'DELETE');
  Future<void> undoMemory(String versionId) =>
      _request('/api/memories/versions/$versionId', null, 'DELETE');
  Future<void> forgetUndone(String versionId) =>
      _request('/api/memories/undone/$versionId', null, 'DELETE');

  Future<void> markWrong(String conversation, String message, String note) =>
      _request('/api/conversations/$conversation/messages/$message/wrong', {
        'note': note,
      }, 'PUT');
  Future<void> unmarkWrong(String conversation, String message) => _request(
    '/api/conversations/$conversation/messages/$message/wrong',
    null,
    'DELETE',
  );

  /// The private test cases, and why this Relay makes none, if so. All that is
  /// asked of them and of comparisons stays out of bug recordings.
  Future<({String? off, List<Json> cases})> testCases() async {
    final data = await _request<Json>('/api/cases', null, null, true);
    return (
      off: data['off'] as String?,
      cases: (data['cases'] as List).cast<Json>(),
    );
  }

  /// Every comparison of versions of memory with its totals, the newest first.
  Future<List<Json>> comparisons() async =>
      (await _request<List>('/api/comparisons', null, null, true)).cast<Json>();

  /// One comparison with the results of each test case.
  Future<Json> comparison(String id) =>
      _request('/api/comparisons/$id', null, null, true);

  /// What one try of a version found, for each check that has a result.
  Future<List<Json>> foundIn(String attempt) async => (await _request<List>(
    '/api/attempts/$attempt/found',
    null,
    null,
    true,
  )).cast<Json>();

  /// Says that one result is "right" or "wrong". Gives the comparison then.
  Future<Json> judge(String attempt, String check, String result) => _request(
    '/api/attempts/$attempt/verdicts',
    {'check': check, 'result': result},
    'POST',
    true,
  );

  /// Lets a comparison send what was read of it to its provider and spend at
  /// most [maxUsd]. [stamp] and [until] are as Relay gave them with that
  /// reading. Gives the comparison then.
  Future<Json> allowComparison(
    String id, {
    required Object? stamp,
    required int? until,
    required double maxUsd,
  }) => _request(
    '/api/comparisons/$id/allow',
    {'stamp': stamp, 'until': until, 'maxUsd': maxUsd},
    'POST',
    true,
  );

  /// Ends a comparison that still runs, so that it sends nothing more. Gives
  /// the comparison then.
  Future<Json> endComparison(String id) =>
      _request('/api/comparisons/$id/end', {}, 'POST', true);

  /// Scores the results of a comparison with the checks as they are now.
  Future<Json> scoreAgain(String id) =>
      _request('/api/comparisons/$id/score', {}, 'POST', true);

  /// A test case as a person reviews it.
  Future<Json> testCase(String id) =>
      _request('/api/cases/$id', null, null, true);

  /// Changes the `checks` or the `source` of a test case, or, by `review`, what
  /// was decided about it. Gives it as it is then.
  Future<Json> changeTestCase(String id, String what, Json body) => _request(
    '/api/cases/$id/$what',
    body,
    what == 'review' ? 'POST' : 'PUT',
    true,
  );

  /// Puts these reports of a test case in a new one, and gives that.
  Future<Json> splitTestCase(String id, List<int> reports) =>
      _request('/api/cases/$id/split', {'reports': reports}, 'POST', true);

  Future<void> deleteTestCase(String id) =>
      _request<void>('/api/cases/$id', null, 'DELETE', true);

  /// The user's messages that can be the one that decided a test case: those
  /// that fit [words] best, or without words the newest.
  Future<List<Json>> decidingMessages(String id, String words) async =>
      (await _request<List>(
        '/api/cases/$id/messages?${Uri(queryParameters: {'q': words}).query}',
        null,
        null,
        true,
      )).cast<Json>();

  Future<Json> providerSettings(String? mode) =>
      _request('/api/settings/provider${mode == null ? '' : '?mode=$mode'}');
  Future<List<Json>> providerModels(Json body) async {
    final result = await _request<Json>('/api/settings/provider/models', body);
    return (result['models'] as List).cast<Json>();
  }

  Future<void> saveProvider(Json body) =>
      _request('/api/settings/provider', body);

  Future<List<Json>> searchApp(String id, String query) async {
    final params = Uri(queryParameters: {'q': query});
    return (await _request<List>('/api/apps/$id/search?${params.query}'))
        .cast<Json>();
  }

  Future<Json> appView(String appId, String token, {Json? source}) {
    final params = Uri(
      queryParameters: {
        if (source != null) 'resourceId': source['resourceId'] as String,
        if (source != null) 'revision': source['revision'] as String,
        'token': token,
        'parentOrigin': origin.origin,
      },
    );
    return _request(
      '/api/apps/${Uri.encodeComponent(appId)}/view?${params.query}',
    );
  }

  Future<Json> readSource(Json source) {
    if (source['revision'] != null) return savedReport(source);
    final params = Uri(
      queryParameters: {'resourceId': source['resourceId'] as String},
    );
    return _request('/api/apps/${source['appId']}/read?${params.query}');
  }

  Future<Json> savedReport(Json source) {
    final params = Uri(
      queryParameters: {
        'resourceId': source['resourceId'] as String,
        'revision': source['revision'] as String,
      },
    );
    return _request('/api/apps/${source['appId']}/report?${params.query}');
  }

  /// The conversation's record as the reply's text, which stays the same
  /// while the conversation does (see [ConversationSnapshot.fromJson]).
  ///
  /// The server answers 304 when the text is the one last returned for [id],
  /// so only that one conversation's last answer is kept.
  Future<String> conversationText(String id) async {
    final kept = _kept?.id == id ? _kept : null;
    var unchanged = false;
    final text = await _text(
      '/api/conversations/$id',
      null,
      null,
      false,
      kept == null ? null : {'If-None-Match': kept.etag},
      (response, text) {
        unchanged = response.statusCode == 304;
        final etag = response.headers['etag'];
        if (response.statusCode == 200 && etag != null) {
          _kept = (id: id, etag: etag, text: text);
        }
      },
    );
    return unchanged ? kept!.text : text!;
  }

  ({String id, String etag, String text})? _kept;

  Future<List<Conversation>> conversations({
    required String query,
    required bool trash,
  }) async {
    final params = Uri(queryParameters: {'q': query});
    final items = await _request<List>(
      trash ? '/api/trash' : '/api/conversations?${params.query}',
    );
    return items.cast<Json>().map(Conversation.fromJson).toList();
  }

  Future<String> createConversation(
    String? botId,
    String? effort,
    String? project,
  ) async =>
      (await _request<Json>('/api/conversations', {
            'botId': botId,
            'reasoningEffort': effort,
            'projectId': project,
          }))['id']
          as String;
  Future<void> setEffort(String id, String? effort) =>
      _request('/api/conversations/$id/settings', {'reasoningEffort': effort});
  Future<String> forwardConversation(String id, Json body) async =>
      (await _request<Json>('/api/conversations/$id/forward', body))['id']
          as String;
  Future<void> trashConversation(String id) =>
      _request('/api/conversations/${Uri.encodeComponent(id)}', null, 'DELETE');
  Future<void> restoreConversation(String id) =>
      _request('/api/conversations/${Uri.encodeComponent(id)}/restore', {});
  Future<void> pinConversation(String id, bool pinned) => _request(
    '/api/conversations/${Uri.encodeComponent(id)}/pinned',
    {'pinned': pinned},
    'PUT',
  );

  Future<String> sendMessage(String id, Json body) async =>
      (await _request<Json>('/api/conversations/$id/messages', body))['id']
          as String;
  Uri captureUrl(String conversationId, String messageId) => origin.resolve(
    '/api/conversations/${Uri.encodeComponent(conversationId)}'
    '/messages/${Uri.encodeComponent(messageId)}/capture',
  );
  Uri toolFileUrl(String conversationId, String toolId) => origin.resolve(
    '/api/conversations/${Uri.encodeComponent(conversationId)}'
    '/tools/${Uri.encodeComponent(toolId)}/file',
  );

  /// The file at [toolFileUrl]. Its bytes stay out of the bug recorder.
  Future<Uint8List> toolFile(String conversationId, String toolId) =>
      _bytes(toolFileUrl(conversationId, toolId), 'File unavailable.');

  /// The screenshot at [captureUrl].
  Future<Uint8List> capture(String conversationId, String messageId) => _bytes(
    captureUrl(conversationId, messageId),
    'The screenshot is no longer saved.',
  );

  Future<Uint8List> _bytes(Uri url, String missing) async {
    final response = await _client
        .get(url)
        .timeout(const Duration(seconds: 30));
    if (response.statusCode >= 400) {
      throw RelayApiException(response.statusCode, missing);
    }
    return response.bodyBytes;
  }

  Future<void> cancelRun(String id) => _request('/api/runs/$id/cancel', {});
  Future<void> acknowledge(String id, Json body) =>
      _request('/api/commands/$id/ack', body);

  Future<Json> saveBugReport(Json report) =>
      _request('/api/bug-reports', report);
  Future<List<Json>> bugReports() async =>
      (await _request<List>('/api/bug-reports')).cast<Json>();
  Future<Json> bugReport(String id) =>
      _request('/api/bug-reports/${Uri.encodeComponent(id)}');

  /// Changes a report's status, category or one linked attempt.
  Future<void> updateBugReport(String id, Json changes) =>
      _request('/api/bug-reports/${Uri.encodeComponent(id)}', changes, 'PATCH');
  Future<void> deleteBugReport(String id) =>
      _request('/api/bug-reports/${Uri.encodeComponent(id)}', null, 'DELETE');

  final _startNotes = <Json>[];
  bool _sendingStartNotes = false;

  /// Sends [note] to the server's record of session starts, in order. Returns
  /// at once and never throws; what could not be sent goes with the next note
  /// while the app runs. A lost reply can repeat a line.
  void noteReportStart(Json note) {
    _startNotes.add(note);
    if (!_sendingStartNotes) unawaited(_sendStartNotes());
  }

  Future<void> _sendStartNotes() async {
    _sendingStartNotes = true;
    while (_startNotes.isNotEmpty) {
      final notes = [..._startNotes];
      try {
        await _request<void>('/api/bug-reports/starts', {'notes': notes});
        _startNotes.removeRange(0, notes.length);
      } catch (_) {
        // A note added meanwhile, such as the dialog's last, gets its own try.
        if (_startNotes.length == notes.length) break;
      }
    }
    _sendingStartNotes = false;
  }

  Future<Uint8List> bugReportScreenshot(String id) =>
      _reportImage(id, 'screenshot');

  /// The page picture an event of the report numbers.
  Future<Uint8List> bugReportPicture(String id, int number) =>
      _reportImage(id, 'pictures/$number');

  Future<Uint8List> _reportImage(String id, String image) async {
    final response = await _client
        .get(
          origin.resolve('/api/bug-reports/${Uri.encodeComponent(id)}/$image'),
        )
        .timeout(const Duration(seconds: 20));
    if (response.statusCode >= 400) {
      throw RelayApiException(response.statusCode, 'Screenshot unavailable.');
    }
    return response.bodyBytes;
  }

  /// The servers named in the host's servers file, each with its state.
  Future<List<Json>> appServers() async =>
      (await _request<List>('/api/app-servers')).cast<Json>();

  /// Starts, stops or restarts a server and returns its state afterwards. A
  /// server that fails, or does not stay running, throws with the reason.
  Future<Json> controlAppServer(String id, String action) async =>
      (await _request<Json>(
            '/api/app-servers/${Uri.encodeComponent(id)}/$action',
            {},
          ))['server']
          as Json;
  Future<Json> setAppServerAutoStart(String id, bool on) => _request(
    '/api/app-servers/${Uri.encodeComponent(id)}/auto-start',
    {'on': on},
    'PUT',
  );

  /// A server's recent log lines. They are the app's own, so they stay out
  /// of bug recordings.
  Future<String> appServerLogs(String id) async =>
      (await _request<Json>(
            '/api/app-servers/${Uri.encodeComponent(id)}/logs',
            null,
            null,
            true,
          ))['text']
          as String;

  // Per-keystroke history calls would flood bug recordings; recordings leave
  // them out. Recording never holds up or breaks browsing, so failures are
  // ignored.
  void browserVisit(String url, String? title) =>
      _quietly('visit', {'url': url, 'title': ?title});
  void browserTyped(String url) => _quietly('typed', {'url': url});
  void browserTitle(String url, String title) =>
      _quietly('title', {'url': url, 'title': title});
  void _quietly(String kind, Json body) =>
      _request<void>('/api/browser-history/$kind', body, 'POST', true).ignore();

  /// Saves this device's open tabs, so another device can open them. Like
  /// the browsing history it is left out of recordings.
  Future<void> saveDeviceTabs(String deviceId, String name, Json tabs) =>
      _request<void>(
        '/api/devices/${Uri.encodeComponent(deviceId)}',
        {'name': name, 'tabs': tabs},
        'PUT',
        true,
      );

  /// Shares a Browser page's title and text for the tab search to match by
  /// meaning (server/tab-search.ts). Like the history, the tab search's calls
  /// are left out of recordings.
  Future<void> indexTabPage(String tabId, String title, String text) =>
      _request<void>(
        '/api/tab-search/pages/${Uri.encodeComponent(tabId)}',
        {'title': title, 'text': text},
        'PUT',
        true,
      );

  /// Tells the tab search that tab [tabId] closed, so Relay drops its page.
  Future<void> forgetTabPage(String tabId) => _request<void>(
    '/api/tab-search/pages/${Uri.encodeComponent(tabId)}',
    null,
    'DELETE',
    true,
  );

  /// The tabs among [tabIds] close in meaning to [query], with their scores,
  /// and those whose page Relay does not hold.
  Future<({Map<String, double> scores, List<String> missing})> similarTabs(
    String query,
    List<String> tabIds,
  ) async {
    final reply = await _request<Json>(
      '/api/tab-search/similar',
      {'query': query, 'tabIds': tabIds},
      'POST',
      true,
    );
    return (
      scores: {
        for (final MapEntry(:key, :value) in (reply['scores'] as Map).entries)
          key as String: (value as num).toDouble(),
      },
      missing: (reply['missing'] as List).cast<String>(),
    );
  }

  /// Whether the tab search matches by meaning: null when this Relay has no
  /// meaning search set up, otherwise whether it is turned on.
  Future<bool?> meaningSearch() async =>
      _meaningOn(await _request<Json>('/api/tab-search/status'));

  /// Turns meaning search on or off for every device, answering as
  /// [meaningSearch] does.
  Future<bool?> turnMeaningSearch(bool on) async => _meaningOn(
    await _request<Json>('/api/tab-search/meaning', {'on': on}, 'PUT'),
  );

  static bool? _meaningOn(Json status) => switch (status['state']) {
    'absent' => null,
    'off' => false,
    _ => true,
  };

  /// Every device's last saved tabs, most recently updated first.
  Future<List<Json>> devices() async =>
      (await _request<List>('/api/devices', null, null, true)).cast<Json>();

  /// The conversation last opened on any device, if it is not in Trash.
  Future<String?> currentConversation() async =>
      (await _request<Json>('/api/current-conversation'))['id'] as String?;

  Future<void> setCurrentConversation(String id) =>
      _request<void>('/api/current-conversation', {'id': id}, 'PUT');

  /// The visited pages that best match [text]; none when the request fails.
  Future<List<({String url, String title})>> browserSuggestions(
    String text,
  ) async {
    final params = Uri(queryParameters: {'q': text});
    try {
      final pages = await _request<List>(
        '/api/browser-history?${params.query}',
        null,
        null,
        true,
      );
      return [
        for (final page in pages.cast<Json>())
          (url: page['url'] as String, title: page['title'] as String),
      ];
    } catch (_) {
      return const [];
    }
  }

  /// The highlights kept for a page address; none when the request fails.
  /// Like the history calls, these stay out of bug recordings.
  Future<List<Json>> highlights(String url) async {
    final params = Uri(queryParameters: {'url': url});
    try {
      final kept = await _request<List>(
        '/api/highlights?${params.query}',
        null,
        null,
        true,
      );
      return kept.cast<Json>();
    } catch (_) {
      return const [];
    }
  }

  Future<void> saveHighlight(String url, Json highlight) =>
      _request('/api/highlights', {...highlight, 'url': url}, 'POST', true);
  Future<void> recolorHighlight(String id, String color) => _request(
    '/api/highlights/${Uri.encodeComponent(id)}',
    {'color': color},
    'PATCH',
    true,
  );
  Future<void> forgetHighlight(String id) => _request(
    '/api/highlights/${Uri.encodeComponent(id)}',
    null,
    'DELETE',
    true,
  );

  /// Each kind of data the server keeps, with its size and its auto-clean
  /// limits: `autoCleanDays`, and on a kind that offers it `autoCleanKeep`
  /// (the newest items kept); null is no limit.
  Future<List<Json>> storedData() async =>
      (await _request<List>('/api/stored-data')).cast<Json>();

  /// Sets one auto-clean [limit] of a kind, `autoCleanDays` or
  /// `autoCleanKeep`. A limit that would delete items now is not saved
  /// without [deleteOlder]: the answer is then how many items, and otherwise 0.
  Future<int> setAutoClean(
    String id,
    String limit,
    int? value, {
    bool deleteOlder = false,
  }) async {
    final reply = await _request<Json>('/api/stored-data/$id', {
      limit: value,
      if (deleteOlder) 'deleteOlder': true,
    }, 'PUT');
    return reply['saved'] == true ? 0 : reply['older'] as int;
  }

  Future<void> clearStoredData(String id) =>
      _request('/api/stored-data/$id', null, 'DELETE');

  /// The folders the agent may read and search through the Files app; each
  /// change answers the whole list.
  Future<List<String>> sharedFolders() async =>
      _folders(await _request<Json>('/api/settings/folders'));
  Future<List<String>> addSharedFolder(String path) async =>
      _folders(await _request<Json>('/api/settings/folders', {'path': path}));
  Future<List<String>> removeSharedFolder(String path) async => _folders(
    await _request<Json>(
      '/api/settings/folders?${Uri(queryParameters: {'path': path}).query}',
      null,
      'DELETE',
    ),
  );
  List<String> _folders(Json reply) => (reply['folders'] as List).cast();

  /// The sites the apps open in VPN tabs, for every device; each change
  /// answers the whole list.
  Future<List<String>> vpnSites() async =>
      _sites(await _request<Json>('/api/settings/vpn-sites'));
  Future<List<String>> addVpnSite(String text) async =>
      _sites(await _request<Json>('/api/settings/vpn-sites', {'site': text}));
  Future<List<String>> removeVpnSite(String site) async => _sites(
    await _request<Json>(
      '/api/settings/vpn-sites?${Uri(queryParameters: {'site': site}).query}',
      null,
      'DELETE',
    ),
  );
  List<String> _sites(Json reply) => (reply['sites'] as List).cast();

  Future<void> checkIdleBeforeRestart(
    String deviceId,
    String windowId, {
    required bool allowOffline,
  }) async {
    final params = Uri(
      queryParameters: {'deviceId': deviceId, 'tabId': windowId},
    );
    try {
      final activity = await _request<Json>(
        '/api/desktop/busy?${params.query}',
      );
      if (activity['busy'] == true) {
        throw StateError(
          'A response is still running. Wait for it before restarting.',
        );
      }
    } on SocketException {
      // A stopped test backend must not strand its client on a preview.
      if (!allowOffline) rethrow;
    }
  }

  Future<http.StreamedResponse> _releaseFile(String file) => _client.send(
    http.Request('GET', origin.resolve('/flutter-updates/$file'))
      ..followRedirects = false,
  );
  Future<http.Response> updateFeed(String file) async =>
      http.Response.fromStream(await _releaseFile(file))
          .timeout(const Duration(seconds: 20));
  Future<http.StreamedResponse> updateArchive(String file) =>
      _releaseFile(file).timeout(const Duration(seconds: 20));

  void close() => _client.close();
}
