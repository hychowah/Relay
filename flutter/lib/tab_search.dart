import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'relay_api.dart';
import 'split_layout.dart';
import 'tab_icon.dart';
import 'workspace.dart';

/// The open tabs that match what the user types in the tab search.
///
/// Words match at once: a tab matches when every typed word is in its title,
/// its address or its page's text, or, for a word of three letters or more,
/// when the word's letters come in order within one word of its title or
/// address ("ghub" finds GitHub). A match at the start of a title word ranks
/// first, then in the title, the address, the text, and letters in order. App
/// tabs match by title only; split tabs and blank tabs never match.
///
/// Once typing pauses, Relay also asks which pages are close in meaning
/// (server/tab-search.ts). That answer only orders tabs that matched the same
/// words, so results never jump, and adds the pages no word matched after
/// them.
///
/// A Browser page is shared with Relay for that, and through it with OpenAI,
/// only when it is an http(s) page outside a VPN tab with no password field
/// (assets/page_password.js; one in another site's frame, or added after the
/// read, is not seen).
/// A page counts only while its tab still shows its address: once the tab
/// moves on, neither its text nor its meaning matches until the page is read
/// again, at its load or when the search opens.
///
/// Create it before the workspace and hand [pageRead] to its pages; call
/// [follow] with the open tabs on every shell build.
class TabSearch extends ChangeNotifier {
  TabSearch(this._api, {this.pause = const Duration(milliseconds: 300)});
  final RelayApi _api;

  /// How long typing pauses before Relay is asked about meaning.
  final Duration pause;

  final _pages = <String, _Page>{};
  List<WorkspaceTab> _tabs = const [];
  bool _open = false;
  String _query = '';
  List<WorkspaceTab> _results = const [];
  Map<String, double> _meaning = const {};
  String? _note;
  Timer? _pause;
  // Counts the queries typed, so a late answer for an older one is dropped.
  int _typed = 0;

  bool get open => _open;
  String get query => _query;

  /// The best matches, at most 8, best first.
  List<WorkspaceTab> get results => _results;

  /// Why only words match now, such as the VPN being off; null when meaning
  /// search answered.
  String? get note => _note;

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
    _tabs = tabs;
    if (!changed) return;
    final open = {for (final tab in tabs) tab.id};
    _pages.removeWhere((id, _) => !open.contains(id));
    if (_open) _results = _rank();
  }

  /// Opens the search, and reads again each loaded Browser page whose tab has
  /// moved on since its last read.
  void show() {
    if (_open) return;
    _open = true;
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

  /// Matches [query] by words now, and by meaning once typing pauses.
  void type(String query) {
    _query = query;
    _meaning = const {};
    _pause?.cancel();
    final typed = ++_typed;
    _results = _rank();
    notifyListeners();
    if (query.trim().isEmpty) return;
    _pause = Timer(pause, () => unawaited(_askMeaning(query, typed)));
  }

  /// Closes the search and forgets the query.
  void hide() {
    if (!_open) return;
    _open = false;
    _pause?.cancel();
    _typed++;
    _query = '';
    _results = const [];
    _meaning = const {};
    _note = null;
    notifyListeners();
  }

  @override
  void dispose() {
    _pause?.cancel();
    super.dispose();
  }

  /// [tab]'s page while the tab still shows it.
  _Page? _shown(WorkspaceTab tab) {
    final page = tab.isBrowser ? _pages[tab.id] : null;
    return page != null && page.url == tab.address ? page : null;
  }

  Future<void> _share(String tabId, _Page page) =>
      _api.indexTabPage(tabId, page.title, page.text).catchError((_) {});

  Future<void> _askMeaning(String query, int typed) async {
    final shared = {
      for (final tab in _tabs)
        if (_shown(tab) case final page? when page.shared) tab.id: page,
    };
    if (shared.isEmpty) {
      // Nothing to ask about, so no reason for words only to show.
      if (_note != null) {
        _note = null;
        notifyListeners();
      }
      return;
    }
    try {
      var answer = await _api.similarTabs(query, shared.keys.toList());
      // Relay forgot these pages, as after a restart: share them again and
      // ask once more.
      if (answer.missing.isNotEmpty) {
        await Future.wait([
          for (final id in answer.missing)
            if (shared[id] case final page?) _share(id, page),
        ]);
        if (typed != _typed) return;
        answer = await _api.similarTabs(query, shared.keys.toList());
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
    final words = _query
        .toLowerCase()
        .split(RegExp(r'\s+'))
        .where((word) => word.isNotEmpty)
        .toList();
    if (words.isEmpty) return const [];
    final found = <({WorkspaceTab tab, double words, double meaning})>[];
    for (final tab in _tabs) {
      if (tab is SplitTab || tab.appId == null) continue;
      final page = _shown(tab);
      final meaning = page != null && page.shared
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
        found.add((tab: tab, words: score, meaning: meaning));
      }
    }
    // Dart's sort may reorder ties; tabs that tie keep the strip's order.
    found.sort(
      (a, b) => a.words != b.words
          ? b.words.compareTo(a.words)
          : a.meaning != b.meaning
          ? b.meaning.compareTo(a.meaning)
          : _tabs.indexOf(a.tab) - _tabs.indexOf(b.tab),
    );
    return [for (final item in found.take(8)) item.tab];
  }
}

/// How well [word] matches: 5 at the start of a title word, 4 in the title,
/// 3 in the address, 2 in the text, 1 for its letters in order within one
/// word of the title or address, else 0.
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
          .any((part) => _inOrder(word, part))) {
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

/// A Browser page as its last read found it.
class _Page {
  _Page(this.url, this.title, this.text, {required this.shared})
    : lowerText = text.toLowerCase();
  final String url, title, text, lowerText;

  /// Whether Relay, and through it OpenAI, may have its text.
  final bool shared;
}

/// The search icon in the toolbar, which opens in place into a field with the
/// matching tabs listed below it. Arrow keys move through them, Enter or a
/// click picks one for [onSelect], and Esc or a click elsewhere closes it.
class TabSearchField extends StatefulWidget {
  const TabSearchField(this.search, {super.key, required this.onSelect});
  final TabSearch search;
  final ValueChanged<WorkspaceTab> onSelect;
  @override
  State<TabSearchField> createState() => _TabSearchFieldState();
}

class _TabSearchFieldState extends State<TabSearchField> {
  TabSearch get search => widget.search;
  final _text = TextEditingController();
  final _focus = FocusNode();
  final _results = OverlayPortalController();
  final _link = LayerLink();
  int _highlighted = 0;

  @override
  void initState() {
    super.initState();
    search.addListener(_changed);
    _focus.addListener(() {
      if (!_focus.hasFocus) search.hide();
    });
    HardwareKeyboard.instance.addHandler(_shortcut);
  }

  // Ctrl+Shift+F opens the search. A keyboard handler, unlike a Shortcuts
  // widget, works wherever Flutter's focus is, or with none, as when a
  // Browser page has the keyboard and leaves the key unused.
  static const _opens = SingleActivator(
    LogicalKeyboardKey.keyF,
    control: true,
    shift: true,
  );

  bool _shortcut(KeyEvent event) {
    if (!_opens.accepts(event, HardwareKeyboard.instance)) return false;
    // A dialog over the workspace keeps the keyboard.
    if (ModalRoute.isCurrentOf(context) == false) return false;
    search.show();
    // Autofocus does not take the keyboard from a field that has it, such as
    // the chat box, so the field asks for it once it is built.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && search.open) _focus.requestFocus();
    });
    return true;
  }

  void _changed() {
    if (!search.open) _text.clear();
    final listed = search.open && search.query.isNotEmpty;
    if (listed != _results.isShowing) {
      listed ? _results.show() : _results.hide();
    }
    setState(() => _highlighted = 0);
  }

  @override
  void dispose() {
    search.removeListener(_changed);
    HardwareKeyboard.instance.removeHandler(_shortcut);
    _text.dispose();
    _focus.dispose();
    super.dispose();
  }

  void _pick(WorkspaceTab tab) {
    search.hide();
    widget.onSelect(tab);
  }

  KeyEventResult _key(FocusNode _, KeyEvent event) {
    if (event is KeyUpEvent) return KeyEventResult.ignored;
    final results = search.results;
    switch (event.logicalKey) {
      case LogicalKeyboardKey.arrowDown when results.isNotEmpty:
        setState(() => _highlighted = (_highlighted + 1) % results.length);
      case LogicalKeyboardKey.arrowUp when results.isNotEmpty:
        setState(
          () => _highlighted =
              (_highlighted - 1 + results.length) % results.length,
        );
      case LogicalKeyboardKey.enter when results.isNotEmpty:
        _pick(results[_highlighted.clamp(0, results.length - 1)]);
      case LogicalKeyboardKey.escape:
        search.hide();
      default:
        return KeyEventResult.ignored;
    }
    return KeyEventResult.handled;
  }

  @override
  Widget build(BuildContext context) {
    final width = MediaQuery.sizeOf(context).width;
    return AnimatedSize(
      duration: MediaQuery.disableAnimationsOf(context)
          ? Duration.zero
          : const Duration(milliseconds: 150),
      child: search.open
          ? CompositedTransformTarget(
              link: _link,
              child: OverlayPortal(
                controller: _results,
                overlayChildBuilder: _list,
                child: SizedBox(
                  width: width < 600 ? width * .45 : 240,
                  child: Focus(
                    onKeyEvent: _key,
                    child: TextField(
                      controller: _text,
                      focusNode: _focus,
                      autofocus: true,
                      onChanged: search.type,
                      onTapOutside: (_) => search.hide(),
                      decoration: const InputDecoration(
                        hintText: 'Search tabs',
                        isDense: true,
                        prefixIcon: Icon(Icons.search, size: 18),
                        prefixIconConstraints: BoxConstraints(minWidth: 34),
                        contentPadding: EdgeInsets.symmetric(
                          horizontal: 10,
                          vertical: 9,
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            )
          : IconButton(
              tooltip: 'Search tabs',
              onPressed: search.show,
              icon: const Icon(Icons.search),
            ),
    );
  }

  Widget _list(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final results = search.results;
    final screen = MediaQuery.sizeOf(context).width;
    return CompositedTransformFollower(
      link: _link,
      targetAnchor: Alignment.bottomRight,
      followerAnchor: Alignment.topRight,
      offset: const Offset(0, 4),
      child: Align(
        alignment: Alignment.topRight,
        child: TextFieldTapRegion(
          child: SizedBox(
            width: screen - 16 < 380 ? screen - 16 : 380,
            child: Material(
              color: colors.surface,
              elevation: 8,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(12),
                side: BorderSide(color: colors.outline),
              ),
              clipBehavior: Clip.antiAlias,
              child: ListView(
                shrinkWrap: true,
                padding: const EdgeInsets.all(6),
                children: [
                  for (final (index, tab) in results.indexed)
                    ListTile(
                      dense: true,
                      selected: index == _highlighted,
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(7),
                      ),
                      leading: TabIcon(tab, size: 16),
                      minLeadingWidth: 16,
                      title: Text(
                        tab.title,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                      subtitle: tab.isBrowser && tab.address != null
                          ? Text(
                              Uri.tryParse(tab.address!)?.host ?? tab.address!,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                            )
                          : null,
                      onTap: () => _pick(tab),
                    ),
                  if (results.isEmpty)
                    const ListTile(dense: true, title: Text('No tab matches')),
                  if (search.note case final note?)
                    Padding(
                      padding: const EdgeInsets.fromLTRB(12, 6, 12, 6),
                      child: Text(
                        note,
                        style: TextStyle(
                          fontSize: 12,
                          color: colors.onSurfaceVariant,
                        ),
                      ),
                    ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
