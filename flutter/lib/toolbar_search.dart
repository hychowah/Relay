// The toolbar's one search box: what is typed in it and what its list offers
// (ToolbarSearch), and the box itself (ToolbarSearchField). Its list is
// ToolbarSearchList, in toolbar_search_list.dart.
import 'dart:async';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'address_switching.dart';
import 'browser_route.dart';
import 'relay_keys.dart';
import 'split_layout.dart';
import 'tab_pictures.dart';
import 'tab_search.dart';
import 'tab_search_box.dart';
import 'toolbar_search_list.dart';
import 'workspace.dart';

/// The toolbar's one search box: the open tabs that match what was typed in
/// one column, the pages visited before in the other, and above both what
/// Enter does: switch to a tab, or open the text as an address or a search.
/// Typing an address or picking a visited page opens it through
/// [Workspace.openTyped]; picking a tab shows it. While Ctrl (Cmd on the
/// Mac) is held, each opens in a new tab, a tab its page. It opens empty
/// ([open]) or
/// with the selected Browser tab's address filled in and selected
/// ([editAddress]); the experiment lists all open pages before typing. It closes when
/// its field loses the keyboard and forgets what was typed; closed by Esc,
/// Enter or a pick, it hands the keyboard to the selected tab's page.
/// Without [tabs] it lists visited pages only.
class ToolbarSearch extends ChangeNotifier {
  ToolbarSearch(
    this.workspace, {
    required this.onSwitch,
    this.tabs,
    this.experiment,
    this.showPage,
  }) {
    _focus.addListener(_focusChanged);
    tabs?.addListener(notifyListeners);
  }
  final Workspace workspace;
  final AddressSwitching? experiment;
  final VoidCallback? showPage;
  bool get addressMode => experiment?.on == true;
  bool get showingOpenPages => addressMode && _query.isEmpty;

  /// Finds the open tabs the list offers.
  final TabSearch? tabs;

  /// Shows an open tab picked from the list.
  final ValueChanged<WorkspaceTab> onSwitch;
  Workspace get w => workspace;
  final _text = TextEditingController();
  final _focus = FocusNode();
  bool _open = false;

  /// The tab selected when the box opened, which the list leaves out.
  WorkspaceTab? _selected;

  /// The text the box opened with, which asks for nothing until edited.
  String _opened = '';

  /// The inline fill-in: what the user typed, the whole address shown, with
  /// the filled-in rest selected after the typed text, and the page's URL.
  ({String typed, String text, String url})? _fill;

  /// The last edit was a deletion or a paste; it lasts until the next edit.
  bool _noFill = false;

  /// The latest visited pages request, kept so that filling in, which changes
  /// the text but not the query, does not ask again.
  ({String query, Future<List<VisitedPage>> pages})? _asked;

  /// The visited pages last answered, listed until the next answer.
  List<VisitedPage> _visited = const [];

  /// The row the keys are on; null while they are in the text.
  ({bool pages, int row})? _highlight;
  bool _numbered = false;
  bool _disposed = false;

  bool get isOpen => _open;

  /// The field's text, for the box's field to edit.
  TextEditingController get controller => _text;

  /// The field's focus, for the box's field to take.
  FocusNode get focus => _focus;

  /// Whether the list shows: while the field has the keyboard and something
  /// is typed or the experiment lists open pages.
  bool get listed => _focus.hasFocus && (_query.isNotEmpty || addressMode);

  /// The open pages before typing in the experiment, otherwise ranked matches.
  List<WorkspaceTab> get tabRows {
    if (showingOpenPages) return List.of(w.tabs);
    final tabs = this.tabs, query = _query;
    return tabs != null &&
            query.isNotEmpty &&
            tabs.place == InToolbar(_selected) &&
            tabs.query == query
        ? tabs.results
        : const [];
  }

  /// The visited pages that match what was typed, best first, leaving out
  /// those an open tab in [tabRows] shows.
  List<VisitedPage> get pageRows {
    if (_query.isEmpty) return const [];
    final open = tabRows;
    return [
      for (final page in _visited)
        if (addressMode
            ? !open.contains(experiment!.matching(w, Uri.parse(page.url)))
            : !open.any((tab) => _samePage(tab.address, page.url)))
          page,
    ];
  }

  /// The open tab Enter switches to while no row is highlighted: the one in
  /// [tabRows] that shows the filled-in page, or, with nothing filled in, the
  /// best whose title is or starts with what was typed. Null when Enter opens
  /// the field's text.
  WorkspaceTab? get enterTab {
    if (addressMode) {
      final url = namedAddress(_destination);
      if (url != null) return experiment!.matching(w, url);
      if (showingOpenPages) return null;
    }
    final rows = tabRows;
    if (!listed || rows.isEmpty) return null;
    if (_text.text == _fill?.text) {
      return rows
          .where((tab) => _samePage(tab.address, _fill!.url))
          .firstOrNull;
    }
    return tabs!.titleMatch;
  }

  /// The highlighted row: a visited page's when [pages], else an open tab's;
  /// null while the keys are in the text.
  ({bool pages, int row})? get highlighted {
    final at = _highlight;
    final rows = at == null || !listed ? 0 : _rows(at.pages);
    return rows == 0 ? null : (pages: at!.pages, row: min(at.row, rows - 1));
  }

  /// Desktop only. Alt (Option on the Mac) is held, so each row shows the key
  /// that opens it.
  bool get numbered => _numbered;

  /// Why only words match the open tabs now; null when meaning answered.
  String? get note => tabs?.note;

  /// Opens the box empty, as the Relay mark and Ctrl+Shift+F do.
  void open() => _show('');

  /// Opens the box with the selected Browser tab's address, all of it
  /// selected so typing replaces it, as a click on that address and Ctrl+L
  /// do. Another kind of tab has no address to edit, so the box opens empty.
  void editAddress() {
    final tab = w.active;
    final url = tab != null && tab.isBrowser ? tab.address : null;
    _show(url == null || url == 'about:blank' ? '' : url);
  }

  void _show(String text) {
    _open = true;
    _selected = w.active;
    _opened = text;
    _fill = null;
    _noFill = false;
    _asked = null;
    _visited = const [];
    _highlight = null;
    _text.value = TextEditingValue(
      text: text,
      selection: TextSelection(baseOffset: 0, extentOffset: text.length),
    );
    tabs?.show(InToolbar(_selected));
    notifyListeners();
  }

  /// Releases the field's text and focus; a list answer or an opening that
  /// finishes afterwards changes nothing.
  @override
  void dispose() {
    _disposed = true;
    tabs?.removeListener(notifyListeners);
    _text.dispose();
    _focus.dispose();
    super.dispose();
  }

  /// The box's keys, sent by the field before it edits. Down moves from the
  /// text into the list, Up and Down move within a column, Left and Right
  /// between the columns, and Up from a column's first row goes back to the
  /// text. Alt+1–9 (Option on the Mac) opens that open tab and Alt+Shift+1–9
  /// that visited page, by the keys' place on the keyboard, whatever the
  /// layout; Alt's own presses are kept from the window too, which on Windows
  /// would otherwise take the next key for its window menu. Ctrl+Enter
  /// (Cmd+Enter on the Mac) opens the typed text, a page or a Browser tab's
  /// page in a new tab. Esc puts back the typed text in place of the
  /// fill-in, or else closes the box. While an input method composes, every
  /// key is its own.
  KeyEventResult key(KeyEvent event) {
    final keys = HardwareKeyboard.instance;
    if (keys.isAltPressed != _numbered) {
      _numbered = keys.isAltPressed;
      notifyListeners();
    }
    if (!_text.value.composing.isCollapsed) return KeyEventResult.ignored;
    if (event.logicalKey == LogicalKeyboardKey.escape) {
      if (event is KeyDownEvent) _escape();
      return KeyEventResult.handled;
    }
    // Handled here, before the field's own Enter opens the selected tab.
    if (event.logicalKey == LogicalKeyboardKey.enter && newTabHeld()) {
      if (event is KeyDownEvent) submitted(newTab: true);
      return KeyEventResult.handled;
    }
    if (!listed) return KeyEventResult.ignored;
    if (_altKeys.contains(event.logicalKey)) return KeyEventResult.handled;
    if (event is KeyUpEvent) return KeyEventResult.ignored;
    final number = _digits.indexOf(event.physicalKey);
    if (number >= 0 && keys.isAltPressed) {
      if (keys.isControlPressed || keys.isMetaPressed) {
        return KeyEventResult.ignored;
      }
      if (keys.isShiftPressed) {
        if (pageRows.elementAtOrNull(number) case final page?) openPage(page);
      } else if (tabRows.elementAtOrNull(number) case final tab?) {
        switchTo(tab);
      }
      return KeyEventResult.handled;
    }
    final at = highlighted;
    if (at == null) {
      if (event.logicalKey != LogicalKeyboardKey.arrowDown) {
        return KeyEventResult.ignored;
      }
      _highlight = (pages: tabRows.isEmpty, row: 0);
    } else {
      switch (event.logicalKey) {
        case LogicalKeyboardKey.arrowDown:
          final last = _rows(at.pages) - 1;
          _highlight = (pages: at.pages, row: min(at.row + 1, last));
        case LogicalKeyboardKey.arrowUp:
          _highlight = at.row == 0 ? null : (pages: at.pages, row: at.row - 1);
        case LogicalKeyboardKey.arrowLeft:
          _toColumn(at, pages: false);
        case LogicalKeyboardKey.arrowRight:
          _toColumn(at, pages: true);
        default:
          return KeyEventResult.ignored;
      }
    }
    notifyListeners();
    return KeyEventResult.handled;
  }

  /// Enter: opens the highlighted row, or else does what the top row says;
  /// in a new tab with [newTab].
  void submitted({bool newTab = false}) {
    final at = highlighted;
    if (at == null) return openTop(newTab: newTab);
    at.pages
        ? openPage(pageRows[at.row], newTab: newTab)
        : openTab(tabRows[at.row], newTab: newTab);
  }

  /// The top row: opens [enterTab], or else the field's text, the filled-in
  /// page's own URL while it is filled in; in a new tab with [newTab].
  void openTop({bool newTab = false}) {
    if (addressMode && _text.text.trim().isEmpty) return _close();
    final tab = enterTab;
    if (tab != null) return openTab(tab, newTab: newTab);
    _openTyped(_destination, newTab: newTab);
  }

  String get _destination =>
      _text.text == _fill?.text ? _fill!.url : _text.text;

  /// Switches to [tab], or with [newTab] opens its page in a new Browser
  /// tab. A tab with no web page, such as an app's, still switches.
  void openTab(WorkspaceTab tab, {bool newTab = false}) {
    final address = tab.isBrowser ? tab.address : null;
    if (newTab && address != null) {
      return _openTyped(address, newTab: true, from: tab);
    }
    switchTo(tab);
  }

  /// Shows [tab] in place of the selected tab, its page with the keyboard.
  void switchTo(WorkspaceTab tab) {
    tabs?.pick(tab);
    _close();
    onSwitch(tab);
    giveKeyboardOnceShown(tab);
  }

  /// Opens the visited [page] in the selected tab, or with [newTab] in a new
  /// one.
  void openPage(VisitedPage page, {bool newTab = false}) =>
      _openTyped(page.url, newTab: newTab);

  /// Opens a second pane from the list before typing.
  void openBeside(WorkspaceTab tab) {
    final target = w.active;
    if (target == null) return;
    _close();
    showPage?.call();
    w.dropInSplit(tab, target, SplitSide.right);
  }

  void _openTyped(String text, {required bool newTab, WorkspaceTab? from}) {
    final url = browserAddress(text);
    if (addressMode && !newTab) {
      final existing = experiment!.matching(w, url);
      if (existing != null) return switchTo(existing);
    }
    final route = addressMode ? w.typedRoute(url, from ?? w.active) : null;
    final current = w.active;
    final browser = current?.loadedPage?.browser;
    final fresh =
        current?.address == 'about:blank' &&
        browser != null &&
        !browser.canGoBack &&
        !browser.canGoForward;
    if (addressMode) showPage?.call();
    _close();
    unawaited(
      w
          .openTyped(
            text,
            newTab: newTab || (addressMode && !fresh),
            newRoute: route,
          )
          .then((_) {
            // The user may have opened the box again meanwhile.
            if (_disposed || _open) return;
            if (w.active case final tab?) giveKeyboardOnceShown(tab);
          }),
    );
  }

  /// Applies the user's own edits, and asks what the list shows for them.
  /// Typing the next filled-in character keeps the rest filled in without
  /// waiting for the server; any other edit drops the fill-in, and a deletion
  /// or a paste fills nothing in until the next edit, as in Chrome. Moving
  /// only the caret is not an edit. Returns [now] itself unless the fill-in
  /// stays.
  TextEditingValue edited(TextEditingValue before, TextEditingValue now) {
    final shown = _fill, typed = now.text, cut = before.selection;
    // The characters the edit put in place of the selection; several at once
    // with no input method composing are a paste.
    final added = typed.length - before.text.length + cut.end - cut.start;
    _highlight = null;
    if (shown != null &&
        _filled(before) &&
        !(addressMode && namedAddress(typed) != null) &&
        now.composing.isCollapsed &&
        now.selection.isCollapsed &&
        now.selection.baseOffset == typed.length &&
        added == 1 &&
        typed.length < shown.text.length &&
        shown.text.toLowerCase().startsWith(typed.toLowerCase())) {
      _noFill = false;
      _fill = (
        typed: typed,
        text: typed + shown.text.substring(typed.length),
        url: shown.url,
      );
      _ask(typed, composing: false);
      return TextEditingValue(
        text: _fill!.text,
        selection: TextSelection(
          baseOffset: typed.length,
          extentOffset: _fill!.text.length,
        ),
      );
    }
    _fill = null;
    _noFill =
        before.composing.isCollapsed &&
        now.composing.isCollapsed &&
        (added < 0 || added > 1 || added == 0 && !cut.isCollapsed);
    _ask(typed, composing: !now.composing.isCollapsed);
    return now;
  }

  /// What the list answers: the typed part while the rest is filled in, else
  /// the field's text; nothing while the field shows what it opened with, or
  /// while it is blank.
  String get _query => _queryOf(_text.text);

  String _queryOf(String text) {
    final query = text == _fill?.text ? _fill!.typed : text;
    return query == _opened || query.trim().isEmpty ? '' : query;
  }

  /// Asks for the rows of the field's new [text]: the visited pages, which
  /// answer later, and the open tabs, which [tabs] matches by words at once
  /// and by meaning once typing pauses and the input method is no longer
  /// [composing] it.
  void _ask(String text, {required bool composing}) {
    final query = _queryOf(text);
    if (query.isEmpty) {
      _asked = null;
      _visited = const [];
    } else {
      // The same query, as when an input method commits the text it
      // composed, fills in again from the answer it already has.
      final asked = _asked?.query == query
          ? _asked!
          : (query: query, pages: w.api.browserSuggestions(query));
      _asked = asked;
      unawaited(asked.pages.then((pages) => _answered(asked, pages)));
    }
    tabs
      ?..show(InToolbar(_selected))
      ..type(query, composing: composing);
    notifyListeners();
  }

  /// Lists the visited [pages] [asked] for, unless another question has been
  /// asked since, and fills in the best after the typed text.
  void _answered(
    ({String query, Future<List<VisitedPage>> pages}) asked,
    List<VisitedPage> pages,
  ) {
    if (_disposed || !identical(asked, _asked)) return;
    // A failed request also answers nothing; ask again next time.
    if (pages.isEmpty) _asked = null;
    _fillIn(asked.query, pages);
    _visited = pages;
    notifyListeners();
  }

  /// Leaving the field closes the box.
  void _focusChanged() {
    _focus.hasFocus ? notifyListeners() : _close();
  }

  /// Closes the box and forgets what was typed.
  void _close() {
    if (!_open) return;
    _open = false;
    _fill = null;
    _asked = null;
    _visited = const [];
    _highlight = null;
    _numbered = false;
    _text.clear();
    if (tabs?.place is InToolbar) tabs!.hide();
    _focus.unfocus();
    notifyListeners();
  }

  void _escape() {
    if (_filled(_text.value)) {
      _text.value = TextEditingValue(
        text: _fill!.typed,
        selection: TextSelection.collapsed(offset: _fill!.typed.length),
      );
      notifyListeners();
      return;
    }
    _close();
    if (w.active case final tab?) giveKeyboardOnceShown(tab);
  }

  int _rows(bool pages) => pages ? pageRows.length : tabRows.length;

  /// Moves the highlight from [at] to the open tabs' column, or with [pages]
  /// the visited pages', when that column has rows.
  void _toColumn(({bool pages, int row}) at, {required bool pages}) {
    final rows = _rows(pages);
    if (rows > 0) _highlight = (pages: pages, row: min(at.row, rows - 1));
  }

  bool _filled(TextEditingValue value) =>
      value.text == _fill?.text &&
      value.selection.start == _fill!.typed.length &&
      value.selection.end == value.text.length &&
      value.composing.isCollapsed;

  /// Fills in the best page after [query] once its answer arrives, if the
  /// user is still editing [query], as typed or filled in, with the caret at
  /// the end and no input method composing.
  void _fillIn(String query, List<VisitedPage> pages) {
    final value = _text.value;
    final atEnd =
        value.selection.isCollapsed &&
        value.selection.baseOffset == value.text.length &&
        value.composing.isCollapsed;
    final typed = _filled(value) ? _fill!.typed : (atEnd ? value.text : null);
    if (_noFill || typed != query || !_focus.hasFocus) return;
    // In the experiment, Enter on an address goes to that exact place even
    // when history contains a longer address with the same prefix.
    final best = addressMode && namedAddress(query) != null
        ? null
        : pages.firstOrNull;
    final text = best == null ? null : inlineCompletion(query, best.url);
    _fill = text == null ? null : (typed: query, text: text, url: best!.url);
    final shown = text ?? query;
    if (shown != value.text) {
      _text.value = TextEditingValue(
        text: shown,
        selection: TextSelection(
          baseOffset: query.length,
          extentOffset: shown.length,
        ),
      );
    }
  }
}

/// The toolbar's [child], the Relay mark, as a button that opens [search] in
/// its place, and the open search's field, with [tabs], the toolbar's tab
/// strip, after it; on a narrow window the open field takes the strip's
/// place, since beside the toolbar's buttons both do not fit. Ctrl+Shift+F
/// (Cmd+Shift+F on the Mac) opens the search empty from anywhere, and Ctrl+L
/// (Cmd+L) with the selected Browser tab's address. The list hangs from the
/// field, with, on the desktop, [pictures]' picture of the tab Enter would
/// show beside it.
class ToolbarSearchField extends StatefulWidget {
  const ToolbarSearchField(
    this.search, {
    super.key,
    required this.child,
    required this.tabs,
    this.pictures,
  });
  final ToolbarSearch search;
  final Widget child;
  final Widget tabs;
  final TabPictures? pictures;

  @override
  State<ToolbarSearchField> createState() => _ToolbarSearchFieldState();
}

class _ToolbarSearchFieldState extends State<ToolbarSearchField> {
  // The list's place in the window is always shown, empty while nothing is
  // listed, so a change during a build never has to show or hide it.
  final _list = OverlayPortalController();
  // Keeps the field and its list as the narrow toolbar's open field moves
  // into the tab strip's place.
  final _portal = GlobalKey();
  late final _changes = Listenable.merge([search, search.controller]);
  ToolbarSearch get search => widget.search;
  bool _open = false;

  @override
  void initState() {
    super.initState();
    _list.show();
    search.addListener(_changed);
    HardwareKeyboard.instance.addHandler(_shortcut);
  }

  void _changed() {
    if (search.isOpen == _open) return;
    setState(() => _open = search.isOpen);
    // Autofocus does not take the keyboard from a field that has it, such as
    // the chat box, so the field asks for it once it is built.
    if (_open) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && search.isOpen) search.focus.requestFocus();
      });
    }
  }

  // A keyboard handler, unlike a Shortcuts widget, works wherever Flutter's
  // focus is, or with none, as when a Browser page has the keyboard and
  // leaves the key unused.
  bool _shortcut(KeyEvent event) {
    final empty = RelayKey.search.accepts(event);
    if (!empty && !RelayKey.address.accepts(event)) return false;
    // A dialog over the workspace keeps the keyboard.
    if (ModalRoute.isCurrentOf(context) == false) return false;
    empty ? search.open() : search.editAddress();
    return true;
  }

  @override
  void dispose() {
    search.removeListener(_changed);
    HardwareKeyboard.instance.removeHandler(_shortcut);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final narrow = MediaQuery.sizeOf(context).width < 600;
    final inStrip = _open && narrow;
    final field = _field(context, narrow: narrow, inStrip: inStrip);
    if (inStrip) return Row(children: [Expanded(child: field)]);
    return Row(
      children: [
        field,
        // The mark's button adds 4 on its right, so the strip starts 18 from
        // the mark; on a phone that is all the room a lone tab's chip has.
        const SizedBox(width: 14),
        Expanded(child: widget.tabs),
      ],
    );
  }

  /// The mark, or the open search's field with its list, 360 wide or,
  /// [inStrip], as wide as the strip's place. Address mode shows the
  /// current address in place of the mark unless [narrow].
  Widget _field(
    BuildContext context, {
    required bool narrow,
    required bool inStrip,
  }) => OverlayPortal.overlayChildLayoutBuilder(
    key: _portal,
    controller: _list,
    overlayChildBuilder: (context, layout) => ListenableBuilder(
      listenable: _changes,
      builder: (context, _) =>
          search.listed ? _hung(context, layout) : const SizedBox.shrink(),
    ),
    child: AnimatedSize(
      // Only opening and closing in place animate: the row sizes a field
      // in the strip's place, and the mark's own size changes with the
      // window.
      key: ValueKey((narrow, inStrip)),
      duration: MediaQuery.disableAnimationsOf(context)
          ? Duration.zero
          : const Duration(milliseconds: 150),
      child: _open
          ? SizedBox(width: inStrip ? null : 360, child: _text())
          : Tooltip(
              message: _hint,
              child: InkWell(
                onTap: search.open,
                borderRadius: BorderRadius.circular(8),
                child: Padding(
                  padding: const EdgeInsets.all(4),
                  child: !search.addressMode || narrow
                      ? widget.child
                      : SizedBox(
                          width: min(
                            360,
                            MediaQuery.sizeOf(context).width * 0.32,
                          ),
                          child: Row(
                            children: [
                              const Icon(Icons.search, size: 18),
                              const SizedBox(width: 8),
                              Expanded(
                                child: Text(
                                  search.w.active?.isBrowser == true &&
                                          search.w.active?.address !=
                                              'about:blank'
                                      ? search.w.active?.address ?? _hint
                                      : search.w.active?.title ?? _hint,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                ),
                              ),
                            ],
                          ),
                        ),
                ),
              ),
            ),
    ),
  );

  Widget _text() => Focus(
    canRequestFocus: false,
    onKeyEvent: (_, event) => search.key(event),
    child: TextField(
      controller: search.controller,
      focusNode: search.focus,
      onTapOutside: (_) => search.focus.unfocus(),
      inputFormatters: [TextInputFormatter.withFunction(search.edited)],
      // Enter acts before the field would give up the keyboard, which
      // closes the box and forgets the text.
      onEditingComplete: search.submitted,
      decoration: const InputDecoration(
        hintText: _hint,
        isDense: true,
        prefixIcon: Icon(Icons.search, size: 18),
        prefixIconConstraints: BoxConstraints(minWidth: 34),
        contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 9),
      ),
    ),
  );

  /// The list, 640 wide so its columns stand side by side, and beside it the
  /// picture of the tab Enter would show: the highlighted open tab's, or,
  /// with no row highlighted, the one the top row switches to.
  Widget _hung(BuildContext context, OverlayChildLayoutInfo layout) {
    final at = search.highlighted;
    final tab = at == null
        ? search.enterTab
        : at.pages
        ? null
        : search.tabRows[at.row];
    return hangFromField(
      context,
      layout,
      width: 640,
      picture: switch ((widget.pictures, tab)) {
        (final pictures?, final tab?) => TabPicture(
          pictures,
          tab,
          key: ValueKey(tab.id),
        ),
        _ => null,
      },
      child: ToolbarSearchList(search),
    );
  }
}

const _hint = 'Search tabs or type a web address';

/// The text that completes [typed] with [url] inline, or null when [url],
/// without its scheme and `www.`, does not continue [typed]. The typed
/// characters stay as typed, and a bare site has no trailing `/`.
String? inlineCompletion(String typed, String url) {
  final prefix = RegExp(r'^(https?://)?(www\.)?', caseSensitive: false);
  final start = typed.replaceFirst(prefix, '');
  var address = url.replaceFirst(prefix, '');
  if (RegExp(r'^[^/]+/$').hasMatch(address)) {
    address = address.substring(0, address.length - 1);
  }
  if (start.isEmpty ||
      address.length <= start.length ||
      !address.toLowerCase().startsWith(start.toLowerCase())) {
    return null;
  }
  return typed + address.substring(start.length);
}

/// A page visited in a Browser tab, as the toolbar's search lists it.
typedef VisitedPage = ({String url, String title});

/// The PhysicalKeyboardKey digits 1 to 9, which open the list's rows with
/// Alt.
const _digits = [
  PhysicalKeyboardKey.digit1,
  PhysicalKeyboardKey.digit2,
  PhysicalKeyboardKey.digit3,
  PhysicalKeyboardKey.digit4,
  PhysicalKeyboardKey.digit5,
  PhysicalKeyboardKey.digit6,
  PhysicalKeyboardKey.digit7,
  PhysicalKeyboardKey.digit8,
  PhysicalKeyboardKey.digit9,
];

const _altKeys = [
  LogicalKeyboardKey.alt,
  LogicalKeyboardKey.altLeft,
  LogicalKeyboardKey.altRight,
];

/// Whether Ctrl (Cmd on the Mac) is held, so that Enter or a click on the
/// list opens the typed text, a page or a Browser tab's page in a new tab.
bool newTabHeld() {
  final keys = HardwareKeyboard.instance;
  return defaultTargetPlatform == TargetPlatform.macOS
      ? keys.isMetaPressed
      : keys.isControlPressed;
}

/// Whether [a] and [b] are the same page, whatever their #fragment.
bool _samePage(String? a, String b) {
  final one = a == null ? null : Uri.tryParse(a), other = Uri.tryParse(b);
  return one != null &&
      other != null &&
      one.removeFragment() == other.removeFragment();
}
