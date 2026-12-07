import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/tab_search.dart';
import 'package:relay_flutter/workspace.dart';

/// Relay's side of the tab search: the pages shared with it and its answers.
class TabSearchRelay {
  final shared = <String>[];
  final forgot = <String>[];
  final asked = <List<String>>[];
  final queries = <String>[];
  final held = <String>{};
  Map<String, double> scores = {};

  /// Scores for one query, in place of [scores].
  final answers = <String, Map<String, double>>{};

  /// When set, meaning answers wait for it.
  Completer<void>? hold;
  http.Response? failure;

  /// The state Relay's status reports, and each turn of meaning search.
  String meaningState = 'ready';
  final turned = <bool>[];
  late final api = RelayApi(
    Uri.parse('http://localhost:3250'),
    client: MockClient((request) async {
      final path = request.url.path;
      if (path == '/api/tab-search/meaning') {
        final on = (jsonDecode(request.body) as Json)['on'] as bool;
        turned.add(on);
        meaningState = on ? 'starting' : 'off';
      }
      if (path == '/api/tab-search/status' ||
          path == '/api/tab-search/meaning') {
        return http.Response(jsonEncode({'state': meaningState}), 200);
      }
      if (path.startsWith('/api/tab-search/pages/')) {
        final id = path.split('/').last;
        if (request.method == 'DELETE') {
          forgot.add(id);
          held.remove(id);
          return http.Response('', 204);
        }
        shared.add('$id ${(jsonDecode(request.body) as Json)['text']}');
        held.add(id);
        return http.Response('', 204);
      }
      final body = jsonDecode(request.body) as Json;
      final query = body['query'] as String;
      queries.add(query);
      if (hold case final hold?) await hold.future;
      if (failure case final failure?) return failure;
      final ids = (body['tabIds'] as List).cast<String>();
      asked.add(ids);
      final scores = answers[query] ?? this.scores;
      return http.Response(
        jsonEncode({
          'scores': {
            for (final id in ids)
              if (held.contains(id) && scores[id] != null) id: scores[id],
          },
          'missing': [
            for (final id in ids)
              if (!held.contains(id)) id,
          ],
        }),
        200,
      );
    }),
  );
}

/// Reads [tab]'s page as loading it would, with [text].
void readTabPage(
  TabSearch search,
  WorkspaceTab tab,
  String text, {
  Json? more,
}) => search.pageRead(tab.id, tab.vpn, {
  'url': tab.address,
  'title': tab.title,
  'text': text,
  ...?more,
});

/// The titles of [search]'s results, best first.
List<String> resultTitles(TabSearch search) => [
  for (final tab in search.results) tab.title,
];
