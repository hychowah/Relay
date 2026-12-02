// How well the tab search finds pages on the evaluation set in
// tests/fixtures/tab-search-eval, by three rankers: meaning only (the recorded
// scores), words only and both together (the real TabSearch, with Relay
// answering 503 or from the recording). The scores come from
// tools/tab-search-eval.ts; without a recording only the set is checked. It
// reports, and fails only on a broken set: see docs/development.md.
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/tab_search.dart';

import 'support/browser_tab.dart';

final _fixtures = Directory('../tests/fixtures/tab-search-eval');
final _recordings = Directory('../tmp/tab-search-eval');
const _models = ['qwen3-embedding-0.6b', 'harrier-oss-v1-270m'];

typedef _Query = ({String q, String kind, String split, List<String> relevant});

/// A query's recorded title and best chunk score for each page.
typedef _Scores = Map<String, Map<String, ({double? title, double? body})>>;

/// Ranks [query]: the ids of the pages shown, best first.
typedef _Ranker = Future<List<String>> Function(String query);

final _pages = [
  for (final page in _json('pages.json') as List)
    (
      id: page['id'] as String,
      title: page['title'] as String,
      url: page['url'] as String,
      text: page['text'] as String,
    ),
];
final _queries = [
  for (final query in _json('queries.json') as List)
    (
      q: query['q'] as String,
      kind: query['kind'] as String,
      split: query['split'] as String,
      relevant: (query['relevant'] as List).cast<String>(),
    ),
];

Object? _json(String name) =>
    jsonDecode(File('${_fixtures.path}/$name').readAsStringSync());

void main() {
  test('the evaluation set is sound', () {
    final ids = {for (final page in _pages) page.id};
    expect(ids, hasLength(_pages.length));
    expect(_queries.length, greaterThanOrEqualTo(100));
    for (final query in _queries) {
      expect(ids.containsAll(query.relevant), isTrue, reason: query.q);
      expect(query.relevant.isEmpty, query.kind == 'unrelated');
      expect(['tune', 'held'], contains(query.split));
    }
    // A cross-language query must have a page that holds none of its words,
    // or words alone could find it.
    final byId = {for (final page in _pages) page.id: page};
    for (final query in _queries.where((query) => query.kind == 'cross')) {
      final words = query.q.toLowerCase().split(RegExp(r'\s+'));
      expect(
        query.relevant.any((id) {
          final page = '${byId[id]!.title} ${byId[id]!.text}'.toLowerCase();
          return !words.any(page.contains);
        }),
        isTrue,
        reason: query.q,
      );
    }
  });

  for (final model in _models) {
    final file = File('${_recordings.path}/$model.json');
    test(
      'report for $model',
      skip: file.existsSync()
          ? false
          : 'no recording; run tools/tab-search-eval.ts $model',
      () async {
        final recording = jsonDecode(file.readAsStringSync()) as Json;
        final scores = <String, Map<String, ({double? title, double? body})>>{
          for (final MapEntry(:key, :value)
              in (recording['scores'] as Map).entries)
            key as String: {
              for (final MapEntry(:key, :value) in (value as Map).entries)
                key as String: (
                  title: (value['title'] as num?)?.toDouble(),
                  body: (value['body'] as num?)?.toDouble(),
                ),
            },
        };
        final tune = [
          for (final q in _queries)
            if (q.split == 'tune') q,
        ];
        final held = [
          for (final q in _queries)
            if (q.split == 'held') q,
        ];

        // `related` is chosen on the tune half only: the score that best
        // trades recall for showing nothing on unrelated queries.
        var related = 0.0, best = double.negativeInfinity;
        for (var at = 200; at <= 700; at += 5) {
          final metrics = await _measure(
            tune,
            (query) async => _meaning(scores, query, at / 1000),
          );
          final gain = metrics['R@8']! - metrics['FP']!;
          if (gain >= best) (best, related) = (gain, at / 1000);
        }

        final words = await _searching(scores, null);
        final both = await _searching(scores, related);
        final rankers = <String, _Ranker>{
          'meaning': (query) async => _meaning(scores, query, related),
          'words': words.rank,
          'both': both.rank,
        };
        final lines = [
          '## $model (related ${related.toStringAsFixed(3)}, '
              'recorded with ${recording['related']})',
          '',
          '| ranker | half | R@1 | R@3 | R@8 | MRR | nDCG@8 | FP | '
              'cross R@3 | typo top 3 | title top 1 |',
          '|---|---|---|---|---|---|---|---|---|---|---|',
        ];
        for (final MapEntry(key: name, value: rank) in rankers.entries) {
          final titles = await _titleTop1(rank);
          for (final (half, queries) in [('held', held), ('tune', tune)]) {
            final m = await _measure(queries, rank);
            lines.add(
              '| $name | $half | ${[
                for (final key in ['R@1', 'R@3', 'R@8', 'MRR', 'nDCG@8', 'FP', 'cross R@3', 'typo']) m[key]!.toStringAsFixed(3),
              ].join(' | ')} | ${titles.toStringAsFixed(3)} |',
            );
          }
        }
        // Words are matched on every keystroke, so their time is the client's.
        final times = <int>[];
        for (final query in _queries) {
          final watch = Stopwatch()..start();
          words.search.type(query.q);
          times.add(watch.elapsedMicroseconds);
        }
        times.sort();
        lines.add(
          '\nWords for ${_pages.length} tabs: p50 '
          '${times[times.length ~/ 2]} µs, p95 '
          '${times[(times.length * .95).ceil() - 1]} µs.',
        );
        lines.add(
          '\nHeld-out queries with no relevant page in the top 3 of both:',
        );
        for (final query in held.where((query) => query.relevant.isNotEmpty)) {
          final shown = await both.rank(query.q);
          if (!shown.take(3).any(query.relevant.contains)) {
            lines.add(
              '- "${query.q}" (${query.kind}): ${shown.take(3).join(', ')}',
            );
          }
        }
        words.search.dispose();
        both.search.dispose();
        // ignore: avoid_print
        print(lines.join('\n'));
      },
    );
  }
}

/// The pages whose closest vector reaches [related], best first, at most 8.
List<String> _meaning(_Scores scores, String query, double related) {
  final found = [
    for (final MapEntry(key: id, value: score) in scores[query.trim()]!.entries)
      if (max(score.title ?? -1, score.body ?? -1) case final best
          when best >= related)
        (id: id, score: best),
  ]..sort((a, b) => b.score.compareTo(a.score));
  return [for (final page in found.take(8)) page.id];
}

/// The real tab search over every page, with Relay answering from the
/// recording, or 503 when [related] is null.
Future<({TabSearch search, _Ranker rank})> _searching(
  _Scores scores,
  double? related,
) async {
  final api = RelayApi(
    Uri.parse('http://localhost:3250'),
    client: MockClient((request) async {
      if (request.method != 'POST') return http.Response('', 204);
      if (related == null) {
        return http.Response(jsonEncode({'error': 'Words only.'}), 503);
      }
      final body = jsonDecode(request.body) as Json;
      final query = body['query'] as String;
      return http.Response(
        jsonEncode({
          'scores': {
            for (final MapEntry(key: id, value: score)
                in scores[query.trim()]!.entries)
              if (max(score.title ?? -1, score.body ?? -1) case final best
                  when best >= related)
                id: best,
          },
          'missing': <String>[],
        }),
        200,
      );
    }),
  );
  final search = TabSearch(api, pause: Duration.zero)..show();
  final tabs = [
    for (final page in _pages) browserTab(page.id, page.title, page.url),
  ];
  search.follow(tabs);
  for (final page in _pages) {
    search.pageRead(page.id, false, {
      'url': page.url,
      'title': page.title,
      'text': page.text,
    });
  }
  await pumpEventQueue();
  return (
    search: search,
    rank: (String query) async {
      search.type(query);
      await pumpEventQueue(times: 50);
      return [for (final tab in search.results) tab.id];
    },
  );
}

/// Recall at 1, 3 and 8, MRR and nDCG at 8 over [queries] with relevant
/// pages; the share of unrelated queries that show anything (FP); recall at 3
/// of cross-language queries; and the share of typo queries with a relevant
/// page in the top 3.
Future<Map<String, double>> _measure(List<_Query> queries, _Ranker rank) async {
  final sums = <String, double>{};
  final counts = <String, int>{};
  void add(String key, double value) {
    sums[key] = (sums[key] ?? 0) + value;
    counts[key] = (counts[key] ?? 0) + 1;
  }

  for (final query in queries) {
    final shown = await rank(query.q);
    if (query.relevant.isEmpty) {
      add('FP', shown.isEmpty ? 0 : 1);
      continue;
    }
    double recall(int k) =>
        shown.take(k).where(query.relevant.contains).length /
        query.relevant.length;
    add('R@1', recall(1));
    add('R@3', recall(3));
    add('R@8', recall(8));
    final first = shown.indexWhere(query.relevant.contains);
    add('MRR', first < 0 ? 0 : 1 / (first + 1));
    var dcg = 0.0, ideal = 0.0;
    for (var i = 0; i < 8; i++) {
      if (i < shown.length && query.relevant.contains(shown[i])) {
        dcg += 1 / (log(i + 2) / ln2);
      }
      if (i < query.relevant.length) ideal += 1 / (log(i + 2) / ln2);
    }
    add('nDCG@8', dcg / ideal);
    if (query.kind == 'cross') add('cross R@3', recall(3));
    if (query.kind == 'typo') {
      add('typo', shown.take(3).any(query.relevant.contains) ? 1 : 0);
    }
  }
  return {
    for (final key in [
      'R@1',
      'R@3',
      'R@8',
      'MRR',
      'nDCG@8',
      'FP',
      'cross R@3',
      'typo',
    ])
      key: counts[key] == null ? double.nan : sums[key]! / counts[key]!,
  };
}

/// The share of pages that come first when their exact title is the query.
Future<double> _titleTop1(_Ranker rank) async {
  var first = 0;
  for (final page in _pages) {
    if ((await rank(page.title)).firstOrNull == page.id) first++;
  }
  return first / _pages.length;
}
