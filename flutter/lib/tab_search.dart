import 'dart:async';
import 'dart:math';

import 'package:material_ui/material_ui.dart';

import 'browser_route.dart';
import 'relay_api.dart';
import 'split_layout.dart';
import 'tab_picks.dart';
import 'workspace.dart';

/// The open tabs that match what the user types in the tab search.
///
/// Words match at once: a tab matches when every typed word is in its title,
/// its address or its page's text, or is close to one word of its title or
/// address: its letters in order within that word ("ghub" finds GitHub), or a
/// typo away from it ("githbu" finds GitHub). A typo is a letter added, left
/// out, changed or swapped with its neighbour; words of three letters or
/// fewer allow none, of up to seven letters one, longer words two. App tabs
/// match by title only; split tabs and blank tabs never match. The search is
/// open in one place at a time, a [TabSearchPlace], which may leave out more.
///
/// Once typing pauses for [pause], Relay ranks the shared pages by meaning,
/// in any language (server/tab-search.ts). One such question runs at a time:
/// when it answers a query the user has since changed, the newest query is
/// asked next and the ones typed between are never sent. Nothing is asked
/// while an input method is still composing. Meaning search can be turned
/// off for every device ([turnMeaning]); words alone match then.
///
/// A tab whose website or app the user picked before for this text comes
/// first, the most picked first ([TabPicks], when the search is given one);
/// then a tab whose title is the query, then those whose title starts with
/// it. The rest are ranked by reciprocal rank fusion: a tab scores 1/(10 +
/// its rank) by words plus the same by meaning, nothing from a ranking that
/// has not found it, so a page close in meaning can rank above weak word
/// matches; the toolbar orders them as [InToolbar] says.
/// Ties keep the strip's order; at most 8 are listed.
/// Before anything is typed, a pane's search lists every tab it can show.
///
/// In the toolbar it also offers the apps that are not open ([apps]).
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
  TabSearch(
    this._api, {
    this.pause = const Duration(milliseconds: 50),
    this._picks,
  });
  final RelayApi _api;

  /// Where picks are kept; without it, the search remembers none.
  final TabPicks? _picks;

  /// How long typing pauses before Relay is asked about meaning.
  final Duration pause;

  final _pages = <String, _Page>{};
  List<WorkspaceTab> _tabs = const [];
  List<WorkspaceApp> _apps = const [];
  TabSearchPlace? _openAt;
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

  bool get open => _openAt != null;
  String get query => _query;

  /// Where the search is open; null while it is closed.
  TabSearchPlace? get place => _openAt;

  /// The split pane a picked tab is shown in, or null when it is shown alone,
  /// as from the toolbar.
  WorkspaceTab? get pane => switch (_openAt) {
    InPane(:final pane) => pane,
    _ => null,
  };

  /// The best matches, at most 8, best first. In a pane's search an empty
  /// query lists every tab the pane can show, in strip order.
  List<WorkspaceTab> get results => _results;

  /// In the toolbar, once something is typed: the apps with a view of their
  /// own that no open tab shows, whose name matches every typed word as an
  /// app tab's title does, by words only. A name that is or starts with the
  /// query comes first, then the better word match, then the apps' order.
  List<WorkspaceApp> get apps {
    final typed = _query.trim().toLowerCase();
    if (_openAt is! InToolbar || typed.isEmpty) return const [];
    final words = typed.split(RegExp(r'\s+'));
    final found = <({int order, WorkspaceApp app, int tier, double words})>[];
    for (final (order, app) in _apps.indexed) {
      if (!app.hasView || _tabs.any((tab) => tab.appId == app.id)) continue;
      final name = app.name.toLowerCase();
      var score = 0.0;
      for (final word in words) {
        final place = _place(word, name, '', '');
        if (place == 0) {
          score = 0;
          break;
        }
        score += place;
      }
      if (score == 0) continue;
      final tier = name == typed ? 2 : (name.startsWith(typed) ? 1 : 0);
      found.add((order: order, app: app, tier: tier, words: score));
    }
    found.sort(
      (a, b) => a.tier != b.tier
          ? b.tier - a.tier
          : a.words != b.words
          ? b.words.compareTo(a.words)
          : a.order - b.order,
    );
    return [for (final item in found) item.app];
  }

  /// The best result whose title is the query or starts with it; null when
  /// none.
  WorkspaceTab? get titleMatch {
    final typed = _query.trim().toLowerCase();
    return typed.isEmpty
        ? null
        : _results.where((tab) => _tier(tab, typed) > 0).firstOrNull;
  }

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

  /// The open tabs, in strip order, and the apps the user may open, none
  /// unless given. Never notifies; it can run in a build.
  void follow(List<WorkspaceTab> tabs, [List<WorkspaceApp> apps = const []]) {
    _apps = apps;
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
    if (_openAt != null) _results = _rank();
  }

  /// Whether [tab] is a Browser tab restored at start and not yet read, which
  /// matches by the meaning Relay may hold under its id from before.
  bool _restored(WorkspaceTab tab) =>
      tab.isBrowser &&
      !tab.vpn &&
      tab.unloaded != null &&
      !_pages.containsKey(tab.id);

  /// Opens the search at [place]; a search open elsewhere closes first.
  /// Reads again each loaded Browser page whose tab has moved on since its
  /// last read.
  void show([TabSearchPlace place = const InToolbar()]) {
    if (place == _openAt) return;
    hide();
    _openAt = place;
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
    if (_asksMeaning) _pause = Timer(pause, () => unawaited(_ask()));
  }

  /// Whether the query is asked about by meaning: not while it is empty or an
  /// input method composes it, nor in the toolbar while it names a web
  /// address.
  bool get _asksMeaning =>
      _query.trim().isNotEmpty &&
      !_composing &&
      !(_openAt is InToolbar && namedAddress(_query) != null);

  /// The user chose [tab] from the results: remembers it for the typed text
  /// on this device, then closes the search, as [hide] does.
  void pick(WorkspaceTab tab) {
    if (_openAt != null) _picks?.add(tab, _query);
    hide();
  }

  /// Closes the search and forgets the query.
  void hide() {
    if (_openAt == null) return;
    _openAt = null;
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
    _openAt = null;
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
          open &&
          _asksMeaning &&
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
    final at = _openAt;
    final typed = _query.trim().toLowerCase();
    final words = typed
        .split(RegExp(r'\s+'))
        .where((word) => word.isNotEmpty)
        .toList();
    bool listed(WorkspaceTab tab) =>
        tab is! SplitTab &&
        tab.appId != null &&
        switch (at) {
          InPane(:final shownInSplit) => !shownInSplit.contains(tab),
          InToolbar(:final selected) => tab != selected,
          null => true,
        };
    if (words.isEmpty) {
      return at is InPane ? _tabs.where(listed).toList() : const [];
    }
    final found =
        <
          ({
            int order,
            WorkspaceTab tab,
            double words,
            double meaning,
            int picks,
          })
        >[];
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
        found.add((
          order: order,
          tab: tab,
          words: score,
          meaning: meaning,
          picks: _picks?.count(tab, typed) ?? 0,
        ));
      }
    }
    final byWords = _ranks([for (final item in found) item.words]);
    final byMeaning = _ranks([for (final item in found) item.meaning]);
    final ranked = [
      for (final (index, item) in found.indexed)
        (
          order: item.order,
          tab: item.tab,
          tier: _tier(item.tab, typed),
          words: item.words,
          meaning: item.meaning,
          picks: item.picks,
          fused:
              (item.words > 0 ? 1 / (10 + byWords[index]) : 0) +
              (item.meaning > 0 ? 1 / (10 + byMeaning[index]) : 0),
        ),
    ];
    ranked.sort((a, b) {
      if (at is InToolbar && (a.words > 0) != (b.words > 0)) {
        return a.words > 0 ? -1 : 1;
      }
      if (a.picks != b.picks) return b.picks - a.picks;
      if (a.tier != b.tier) return b.tier - a.tier;
      if (at is InToolbar) {
        final by = a.words > 0
            ? b.words.compareTo(a.words)
            : b.meaning.compareTo(a.meaning);
        if (by != 0) return by;
      } else if (a.fused != b.fused) {
        return b.fused.compareTo(a.fused);
      }
      return a.order - b.order;
    });
    return [for (final item in ranked.take(8)) item.tab];
  }
}

/// Where the one open tab search lists its results. The place sets what is
/// listed; opening the search in another place closes it in the old one.
sealed class TabSearchPlace {
  const TabSearchPlace();
}

/// The toolbar's search, which never lists [selected], the tab shown when it
/// opened. Its rows are numbered, so word matches keep the order words give
/// them when meaning answers, and meaning only adds tabs after them, even a
/// tab picked before. Text that names a web address ([namedAddress]) matches
/// by words only.
final class InToolbar extends TabSearchPlace {
  const InToolbar([this.selected]);
  final WorkspaceTab? selected;

  @override
  bool operator ==(Object other) =>
      other is InToolbar && other.selected == selected;

  @override
  int get hashCode => Object.hash(InToolbar, selected);
}

/// A split pane's search: before anything is typed it lists every tab the
/// pane can show; it never lists the tabs the split shows. The same place for
/// the same [pane].
final class InPane extends TabSearchPlace {
  InPane(this.pane, Iterable<WorkspaceTab> shownInSplit)
    : shownInSplit = {...shownInSplit};
  final WorkspaceTab pane;
  final Set<WorkspaceTab> shownInSplit;

  @override
  bool operator ==(Object other) => other is InPane && other.pane == pane;

  @override
  int get hashCode => pane.hashCode;
}

/// 2 when [tab]'s title is [typed], 1 when it starts with it, else 0.
int _tier(WorkspaceTab tab, String typed) =>
    switch (tab.title.trim().toLowerCase()) {
      final title when title == typed => 2,
      final title when title.startsWith(typed) => 1,
      _ => 0,
    };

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
