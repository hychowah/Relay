import 'dart:async';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:material_ui/material_ui.dart';

import 'relay_api.dart';
import 'split_layout.dart';
import 'workspace.dart';

/// The open tabs that match what the user types in the tab search.
///
/// Words match at once: a tab matches when every typed word is in its title,
/// its address or its page's text, or is close to one word of its title or
/// address: its letters in order within that word ("ghub" finds GitHub), or a
/// typo away from it ("githbu" finds GitHub). A typo is a letter added, left
/// out, changed or swapped with its neighbour; words of three letters or
/// fewer allow none, of up to seven letters one, longer words two. App tabs
/// match by title only; split tabs and blank tabs never match, nor, in a
/// split pane's search, the tabs the split already shows.
///
/// Once typing pauses for [pause], Relay ranks the shared pages by meaning,
/// in any language (server/tab-search.ts). One such question runs at a time:
/// when it answers a query the user has since changed, the newest query is
/// asked next and the ones typed between are never sent. Nothing is asked
/// while an input method is still composing. Meaning search can be turned
/// off for every device ([turnMeaning]); words alone match then.
///
/// A tab whose title is the query comes first, then those whose title starts
/// with it. The rest are ranked by reciprocal rank fusion: a tab scores
/// 1/(10 + its rank) by words plus the same by meaning, nothing from a
/// ranking that has not found it, so a page close in meaning can rank above
/// weak word matches. Ties keep the strip's order; at most 8 are listed.
/// Before anything is typed, a pane's search lists every tab it can show.
///
/// A Browser page is shared with Relay, whose own GPU turns it into vectors
/// that stay in Relay's memory, only when it is an http(s) page outside a VPN
/// tab with no password field (assets/page_password.js; one in another site's
/// frame, or added after the read, is not seen). Relay forgets a tab's page
/// when the tab closes, or when its new page may not be shared.
/// A page counts only while its tab still shows its address: once the tab
/// moves on, neither its text nor its meaning matches until the page is read
/// again, at its load or when the search opens. A Browser tab restored at
/// start keeps its id but not its text: until it loads, its words match by
/// title and address, and its meaning matches when Relay still holds its page
/// from before the restart.
///
/// Create it before the workspace and hand [pageRead] to its pages; call
/// [follow] with the open tabs on every shell build.
class TabSearch extends ChangeNotifier {
  TabSearch(this._api, {this.pause = const Duration(milliseconds: 50)});
  final RelayApi _api;

  /// How long typing pauses before Relay is asked about meaning.
  final Duration pause;

  final _pages = <String, _Page>{};
  List<WorkspaceTab> _tabs = const [];
  bool _open = false;
  WorkspaceTab? _pane;
  Set<WorkspaceTab> _shownInSplit = const {};
  String _query = '';
  bool _composing = false;
  List<WorkspaceTab> _results = const [];
  Map<String, double> _meaning = const {};
  String? _note;
  bool? _meaningOn;
  Timer? _pause;
  bool _asking = false;
  // Counts the queries typed, so a late answer for an older one is dropped.
  int _typed = 0;

  bool get open => _open;
  String get query => _query;

  /// The split pane a picked tab is shown in, or null when it is shown alone,
  /// as from the toolbar.
  WorkspaceTab? get pane => _pane;

  /// The best matches, at most 8, best first. In a pane's search an empty
  /// query lists every tab the pane can show, in strip order.
  List<WorkspaceTab> get results => _results;

  /// Why only words match now, such as the meaning model loading; null when
  /// meaning search answered.
  String? get note => _note;

  /// Whether Relay's meaning search is turned on, as last read; null until
  /// read, or when this Relay has none set up.
  bool? get meaningOn => _meaningOn;

  /// Reads whether meaning search is on; a failed read keeps the last value.
  Future<void> readMeaning() async {
    try {
      _setMeaning(await _api.meaningSearch());
    } catch (_) {}
  }

  /// Turns meaning search on or off for every device; [meaningOn] follows
  /// Relay's answer, and a failed call leaves it as it was.
  Future<void> turnMeaning(bool on) async {
    try {
      _setMeaning(await _api.turnMeaningSearch(on));
    } catch (_) {}
  }

  void _setMeaning(bool? value) {
    if (value == _meaningOn) return;
    _meaningOn = value;
    notifyListeners();
  }

  /// Takes what a page read found on tab [tabId]'s page, and shares it with
  /// Relay when it may and its text changed.
  void pageRead(String tabId, bool vpn, Json read) {
    final url = read['url'] as String? ?? '';
    final page = _Page(
      url,
      read['title'] as String? ?? '',
      read['text'] as String? ?? '',
      shared:
          !vpn &&
          read['password'] != true &&
          (url.startsWith('https://') || url.startsWith('http://')),
    );
    final before = _pages[tabId];
    _pages[tabId] = page;
    // Relay may hold the tab's last shared page, from this run or before a
    // restart, which a restored tab would otherwise match by.
    if (!page.shared && before?.shared != false) {
      unawaited(_api.forgetTabPage(tabId).catchError((_) {}));
    }
    if (page.shared &&
        (before == null ||
            !before.shared ||
            before.title != page.title ||
            before.text != page.text)) {
      unawaited(_share(tabId, page));
    }
  }

  /// The open tabs, in strip order. Never notifies; it can run in a build.
  void follow(List<WorkspaceTab> tabs) {
    final changed =
        tabs.length != _tabs.length ||
        tabs.indexed.any((item) => !identical(item.$2, _tabs[item.$1]));
    final before = _tabs;
    _tabs = tabs;
    // A page that moved on in place, as a single-page site does, is read
    // again only at its next load or search; Relay forgets the page it left
    // so that a restart cannot match the tab by it.
    for (final tab in tabs) {
      final page = _pages[tab.id];
      if (page != null && page.shared && page.url != tab.address) {
        _pages[tab.id] = _Page(page.url, page.title, page.text, shared: false);
        unawaited(_api.forgetTabPage(tab.id).catchError((_) {}));
      }
    }
    if (!changed) return;
    final open = {for (final tab in tabs) tab.id};
    final closed = {
      ..._pages.keys,
      // A restored tab whose page Relay may hold without a read this run.
      for (final tab in before)
        if (tab.isBrowser) tab.id,
    }.difference(open);
    for (final id in closed) {
      _pages.remove(id);
      unawaited(_api.forgetTabPage(id).catchError((_) {}));
    }
    if (_open) _results = _rank();
  }

  /// Whether [tab] is a Browser tab restored at start and not yet read, which
  /// matches by the meaning Relay may hold under its id from before.
  bool _restored(WorkspaceTab tab) =>
      tab.isBrowser &&
      !tab.vpn &&
      tab.unloaded != null &&
      !_pages.containsKey(tab.id);

  /// Opens the search, for split [pane] when given, which leaves out the
  /// tabs [shownInSplit]; a search open elsewhere closes first. Reads again
  /// each loaded Browser page whose tab has moved on since its last read.
  void show({
    WorkspaceTab? pane,
    Iterable<WorkspaceTab> shownInSplit = const [],
  }) {
    if (_open && pane == _pane) return;
    hide();
    _open = true;
    _pane = pane;
    _shownInSplit = {...shownInSplit};
    _results = _rank();
    notifyListeners();
    for (final tab in _tabs) {
      final browser = tab.isBrowser ? tab.loadedPage?.browser : null;
      if (browser == null || _pages[tab.id]?.url == tab.address) continue;
      // The tab may switch network during the read, which replaces its page:
      // the read keeps the page's own VPN flag, and a replaced page's is dropped.
      final vpn = tab.vpn;
      unawaited(
        browser
            .read()
            .then((read) {
              if (identical(tab.loadedPage?.browser, browser)) {
                pageRead(tab.id, vpn, read);
              }
            })
            .catchError((_) {}),
      );
    }
  }

  /// Matches [query] by words now, and by meaning once typing pauses and the
  /// input method is no longer [composing] it.
  void type(String query, {bool composing = false}) {
    _query = query;
    _composing = composing;
    _meaning = const {};
    _pause?.cancel();
    _typed++;
    _results = _rank();
    notifyListeners();
    if (query.trim().isEmpty || composing) return;
    _pause = Timer(pause, () => unawaited(_ask()));
  }

  /// Closes the search and forgets the query.
  void hide() {
    if (!_open) return;
    _open = false;
    _pane = null;
    _shownInSplit = const {};
    _pause?.cancel();
    _typed++;
    _query = '';
    _composing = false;
    _results = const [];
    _meaning = const {};
    _note = null;
    notifyListeners();
  }

  @override
  void dispose() {
    _pause?.cancel();
    _typed++;
    _open = false;
    super.dispose();
  }

  /// [tab]'s page while the tab still shows it.
  _Page? _shown(WorkspaceTab tab) {
    final page = tab.isBrowser ? _pages[tab.id] : null;
    return page != null && page.url == tab.address ? page : null;
  }

  Future<void> _share(String tabId, _Page page) =>
      _api.indexTabPage(tabId, page.title, page.text).catchError((_) {});

  /// Asks about the query, then about the newest one typed meanwhile, unless
  /// its pause is still running and will ask itself.
  Future<void> _ask() async {
    if (_asking) return;
    _asking = true;
    try {
      int typed;
      do {
        typed = _typed;
        await _askMeaning(_query, typed);
      } while (typed != _typed &&
          _open &&
          _query.trim().isNotEmpty &&
          !_composing &&
          !(_pause?.isActive ?? false));
    } finally {
      _asking = false;
    }
  }

  Future<void> _askMeaning(String query, int typed) async {
    final shared = {
      for (final tab in _tabs)
        if (_shown(tab) case final page? when page.shared) tab.id: page,
    };
    final ids = [
      ...shared.keys,
      for (final tab in _tabs)
        if (_restored(tab)) tab.id,
    ];
    if (ids.isEmpty) {
      // Nothing to ask about, so no reason for words only to show.
      if (_note != null) {
        _note = null;
        notifyListeners();
      }
      return;
    }
    try {
      var answer = await _api.similarTabs(query, ids);
      // Relay forgot these pages, as after a restart: share them again and
      // ask once more. A restored tab's page, not read yet, cannot be.
      final again = [
        for (final id in answer.missing)
          if (shared[id] case final page?) _share(id, page),
      ];
      if (again.isNotEmpty) {
        await Future.wait(again);
        if (typed != _typed) return;
        answer = await _api.similarTabs(query, ids);
      }
      if (typed != _typed) return;
      _meaning = answer.scores;
      _note = null;
    } catch (error) {
      if (typed != _typed) return;
      _note = error is RelayApiException && error.status == 503
          ? error.message
          : 'Matching words only: Relay could not match by meaning.';
    }
    _results = _rank();
    notifyListeners();
  }

  List<WorkspaceTab> _rank() {
    final typed = _query.trim().toLowerCase();
    final words = typed
        .split(RegExp(r'\s+'))
        .where((word) => word.isNotEmpty)
        .toList();
    bool listed(WorkspaceTab tab) =>
        tab is! SplitTab && tab.appId != null && !_shownInSplit.contains(tab);
    if (words.isEmpty) {
      return _pane == null ? const [] : _tabs.where(listed).toList();
    }
    final found =
        <({int order, WorkspaceTab tab, double words, double meaning})>[];
    for (final (order, tab) in _tabs.indexed) {
      if (!listed(tab)) continue;
      final page = _shown(tab);
      final meaning = (page != null && page.shared) || _restored(tab)
          ? _meaning[tab.id] ?? 0.0
          : 0.0;
      final title = tab.title.toLowerCase();
      final address = tab.isBrowser ? (tab.address ?? '').toLowerCase() : '';
      var score = 0.0;
      for (final word in words) {
        final place = _place(word, title, address, page?.lowerText ?? '');
        if (place == 0) {
          score = 0;
          break;
        }
        score += place;
      }
      if (score > 0 || meaning > 0) {
        found.add((order: order, tab: tab, words: score, meaning: meaning));
      }
    }
    final byWords = _ranks([for (final item in found) item.words]);
    final byMeaning = _ranks([for (final item in found) item.meaning]);
    final ranked = [
      for (final (index, item) in found.indexed)
        (
          order: item.order,
          tab: item.tab,
          tier: switch (item.tab.title.trim().toLowerCase()) {
            final title when title == typed => 2,
            final title when title.startsWith(typed) => 1,
            _ => 0,
          },
          fused:
              (item.words > 0 ? 1 / (10 + byWords[index]) : 0) +
              (item.meaning > 0 ? 1 / (10 + byMeaning[index]) : 0),
        ),
    ];
    ranked.sort(
      (a, b) => a.tier != b.tier
          ? b.tier - a.tier
          : a.fused != b.fused
          ? b.fused.compareTo(a.fused)
          : a.order - b.order,
    );
    return [for (final item in ranked.take(8)) item.tab];
  }
}

/// Each score's rank, 1 for the highest; equal scores share a rank.
List<int> _ranks(List<double> scores) => [
  for (final score in scores) 1 + scores.where((other) => other > score).length,
];

/// How well [word] matches: 5 at the start of a title word, 4 in the title,
/// 3 in the address, 2 in the text, 1 when its letters come in order within
/// one word of the title or address or it is a typo away from one, else 0.
double _place(String word, String title, String address, String text) {
  if (RegExp(
    '(^|[^\\p{L}\\p{N}])${RegExp.escape(word)}',
    unicode: true,
  ).hasMatch(title)) {
    return 5;
  }
  if (title.contains(word)) return 4;
  if (address.contains(word)) return 3;
  if (text.contains(word)) return 2;
  if (word.length >= 3 &&
      '$title $address'
          .split(RegExp(r'[^\p{L}\p{N}]+', unicode: true))
          .any((part) => _inOrder(word, part) || _typo(word, part))) {
    return 1;
  }
  return 0;
}

bool _inOrder(String word, String part) {
  var at = 0;
  for (final letter in part.split('')) {
    if (at < word.length && letter == word[at]) at++;
  }
  return at == word.length;
}

/// Whether [part] is as many typos from [word] as it allows: none for a word
/// of three letters or fewer, one up to seven letters, two for longer words.
/// A typo is a letter added, left out, changed, or swapped with its
/// neighbour (optimal string alignment distance).
bool _typo(String word, String part) {
  final allowed = word.length <= 3 ? 0 : (word.length <= 7 ? 1 : 2);
  if (allowed == 0 || (word.length - part.length).abs() > allowed) {
    return false;
  }
  // The distance table's rows: two back, one back, and this one.
  var before = List.filled(part.length + 1, 0);
  var last = [for (var j = 0; j <= part.length; j++) j];
  for (var i = 1; i <= word.length; i++) {
    final row = List.filled(part.length + 1, i);
    var least = i;
    for (var j = 1; j <= part.length; j++) {
      final changed = word[i - 1] == part[j - 1] ? 0 : 1;
      var cost = min(min(last[j] + 1, row[j - 1] + 1), last[j - 1] + changed);
      if (i > 1 &&
          j > 1 &&
          word[i - 1] == part[j - 2] &&
          word[i - 2] == part[j - 1]) {
        cost = min(cost, before[j - 2] + 1);
      }
      row[j] = cost;
      least = min(least, cost);
    }
    // Every later row is at least this row's least.
    if (least > allowed) return false;
    (before, last) = (last, row);
  }
  return last[part.length] <= allowed;
}

/// A Browser page as its last read found it.
class _Page {
  _Page(this.url, this.title, this.text, {required this.shared})
    : lowerText = text.toLowerCase();
  final String url, title, text, lowerText;

  /// Whether Relay may have its text.
  final bool shared;
}
