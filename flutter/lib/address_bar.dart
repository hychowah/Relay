import 'dart:async';
import 'dart:io' show Platform;
import 'dart:math';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'address_list.dart';
import 'browser_ad_block.dart';
import 'browser_route.dart';
import 'page_surface.dart';
import 'tab_search.dart';
import 'tab_search_box.dart';
import 'workspace.dart';

/// The selected tab's address as the user edits it in the Browser bar, and
/// the list below it: the open tabs that match what was typed in one column,
/// visited pages in the other, and above both what Enter does. It outlives
/// the bar, which is rebuilt as the selected tab, its pane or fullscreen
/// changes, so an unsent edit stays until the selected page's address changes.
/// Call [follow] with the selected tab, of any kind, on every shell build.
/// With [history], the list has visited pages and Go records the page it
/// opens as typed; with [tabs], it has the open tabs that match. Every edit
/// returns the keys to the text; the list shows while the field has the
/// keyboard and a column has rows.
class AddressInput extends ChangeNotifier {
  AddressInput(
    this.workspace, {
    required this.onSwitch,
    this.history = false,
    this.tabs,
  }) {
    _addressFocus.addListener(_focusChanged);
    tabs?.addListener(notifyListeners);
  }
  final Workspace workspace;
  final bool history;

  /// Finds the open tabs the list offers.
  final TabSearch? tabs;

  /// Shows an open tab picked from the list.
  final ValueChanged<WorkspaceTab> onSwitch;
  Workspace get w => workspace;
  final _address = TextEditingController();
  final _addressFocus = FocusNode();
  bool _addressWasFocused = false;
  WorkspaceTab? _tab;

  /// The inline fill-in: what the user typed, the whole address shown, with
  /// the filled-in rest selected after the typed text, and the page's URL.
  ({String typed, String text, String url})? _fill;

  /// The last edit was a deletion or a paste, or Esc removed the fill-in
  /// (which also hides the list); each lasts until the user's next edit.
  bool _noFill = false, _escaped = false;

  /// The latest visited pages request, kept so that filling in, which changes
  /// the text but not the query, does not ask again until the page changes.
  ({String query, Future<List<VisitedPage>> pages})? _asked;

  /// The visited pages last answered, listed until the next answer.
  List<VisitedPage> _visited = const [];

  /// The row the keys are on; null while they are in the text.
  ({bool pages, int row})? _highlight;
  bool _numbered = false;
  String? _lastPageUrl;
  bool _disposed = false;

  /// The field's text, for the bar's field to edit.
  TextEditingController get controller => _address;

  /// The field's focus, for the bar's field to take.
  FocusNode get focus => _addressFocus;

  /// Whether the list shows.
  bool get listed =>
      _addressFocus.hasFocus && (tabRows.isNotEmpty || pageRows.isNotEmpty);

  /// The open tabs that match what was typed, best first, never the selected
  /// tab itself.
  List<WorkspaceTab> get tabRows {
    final tabs = this.tabs, tab = _tab, query = _query;
    return tabs != null &&
            tab != null &&
            query.isNotEmpty &&
            tabs.place == InAddressBar(tab) &&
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
        if (!open.any((tab) => _samePage(tab.address, page.url))) page,
    ];
  }

  /// The open tab Enter switches to while no row is highlighted: the one in
  /// [tabRows] that shows the filled-in page, or, with nothing filled in, the
  /// best whose title is or starts with what was typed. Null when Enter opens
  /// the field's address.
  WorkspaceTab? get enterTab {
    final rows = tabRows;
    if (!listed || rows.isEmpty) return null;
    if (_address.text == _fill?.text) {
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

  /// Shows [tab]'s address, dropping any edit, fill-in and list, when it
  /// differs from the address last followed.
  void follow(WorkspaceTab? tab) {
    _tab = tab;
    final url = tab?.address;
    if (url != _lastPageUrl) {
      _lastPageUrl = url;
      _fill = null;
      _asked = null;
      _visited = const [];
      _highlight = null;
      _address.text = url == 'about:blank' ? '' : url ?? '';
    }
  }

  /// Releases the field's text and focus; a list answer or a Go that
  /// finishes afterwards changes nothing.
  @override
  void dispose() {
    _disposed = true;
    tabs?.removeListener(notifyListeners);
    _address.dispose();
    _addressFocus.dispose();
    super.dispose();
  }

  /// The list's keys, sent by the field before it edits. Down moves from the
  /// text into the list, Up and Down move within a column, Left and Right
  /// between the columns, and Up from a column's first row goes back to the
  /// text. Alt+1–9 (Option on the Mac) opens that open tab and Alt+Shift+1–9
  /// that visited page, by the keys' place on the keyboard, whatever the
  /// layout; Alt's own presses are kept from the window too, which on Windows
  /// would otherwise take the next key for its window menu. Esc puts back the
  /// typed text in place of the fill-in and hides the list until the next
  /// edit. While an input method composes, every key is its own.
  KeyEventResult key(KeyEvent event) {
    final keys = HardwareKeyboard.instance;
    if (keys.isAltPressed != _numbered) {
      _numbered = keys.isAltPressed;
      notifyListeners();
    }
    if (!_address.value.composing.isCollapsed) return KeyEventResult.ignored;
    final listed = this.listed;
    if (event.logicalKey == LogicalKeyboardKey.escape &&
        (listed || _filled(_address.value))) {
      if (event is KeyDownEvent) _escape();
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

  /// Enter: opens the highlighted row, or else does what the top row says.
  void submitted() {
    final at = highlighted;
    if (at == null) return openTop();
    at.pages ? openPage(pageRows[at.row]) : switchTo(tabRows[at.row]);
  }

  /// The top row: switches to [enterTab], or else opens the field's address.
  void openTop() {
    final tab = enterTab;
    _addressFocus.unfocus();
    tab == null ? go() : switchTo(tab);
  }

  /// Shows [tab] in place of the selected tab, its page with the keyboard.
  void switchTo(WorkspaceTab tab) {
    tabs?.pick(tab);
    _addressFocus.unfocus();
    onSwitch(tab);
    giveKeyboardOnceShown(tab);
  }

  /// Opens the visited [page] in the selected tab.
  void openPage(VisitedPage page) {
    _addressFocus.unfocus();
    _go(page.url);
  }

  /// A pointer went down on the field; [tapped] then knows whether the tap
  /// focused it.
  void pointerDown() => _addressWasFocused = _addressFocus.hasFocus;

  /// A tap that focused the field selects all of its text.
  void tapped() {
    if (!_addressWasFocused) {
      _address.selection = TextSelection(
        baseOffset: 0,
        extentOffset: _address.text.length,
      );
    }
  }

  /// The Go button: opens the field's address.
  void go() => _go(_addressTarget);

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
    _escaped = false;
    _highlight = null;
    if (shown != null &&
        _filled(before) &&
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
  /// the field's text; nothing while the field shows the address the app
  /// wrote, after Esc, or while it is blank.
  String get _query => _queryOf(_address.text);

  String _queryOf(String text) {
    final query = text == _fill?.text ? _fill!.typed : text;
    return _escaped || query == _lastPageUrl || query.trim().isEmpty
        ? ''
        : query;
  }

  /// Asks for the rows of the field's new [text]: the visited pages, which
  /// answer later, and the open tabs, which [tabs] matches by words at once
  /// and by meaning once typing pauses and the input method is no longer
  /// [composing] it.
  void _ask(String text, {required bool composing}) {
    final query = _queryOf(text), tab = _tab;
    if (query.isEmpty) {
      _asked = null;
      _visited = const [];
      if (tabs?.place is InAddressBar) tabs!.hide();
    } else {
      if (history) {
        // The same query, as when an input method commits the text it
        // composed, fills in again from the answer it already has.
        final asked = _asked?.query == query
            ? _asked!
            : (query: query, pages: w.api.browserSuggestions(query));
        _asked = asked;
        unawaited(asked.pages.then((pages) => _answered(asked, pages)));
      }
      if (tabs case final tabs? when tab != null) {
        tabs.show(InAddressBar(tab));
        tabs.type(query, composing: composing);
      }
    }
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

  /// Leaving the field drops the list; coming back asks for it again.
  void _focusChanged() {
    final value = _address.value;
    if (_addressFocus.hasFocus) {
      return _ask(value.text, composing: !value.composing.isCollapsed);
    }
    _asked = null;
    _visited = const [];
    _highlight = null;
    _numbered = false;
    if (tabs?.place is InAddressBar) tabs!.hide();
    notifyListeners();
  }

  void _escape() {
    if (_filled(_address.value)) {
      _address.value = TextEditingValue(
        text: _fill!.typed,
        selection: TextSelection.collapsed(offset: _fill!.typed.length),
      );
    }
    _escaped = true;
    _highlight = null;
    if (tabs?.place is InAddressBar) tabs!.hide();
    notifyListeners();
  }

  int _rows(bool pages) => pages ? pageRows.length : tabRows.length;

  /// Moves the highlight from [at] to the open tabs' column, or with [pages]
  /// the visited pages', when that column has rows.
  void _toColumn(({bool pages, int row}) at, {required bool pages}) {
    final rows = _rows(pages);
    if (rows > 0) _highlight = (pages: pages, row: min(at.row, rows - 1));
  }

  /// What the address bar opens: the suggested page's own URL while its
  /// filled-in text is shown, selected or accepted with the caret, since the
  /// text drops its scheme, `www.` and final `/`; otherwise the text as typed.
  String get _addressTarget =>
      _address.text == _fill?.text ? _fill!.url : _address.text;

  /// Opens [text] from the address bar; the page it lands on counts as typed.
  Future<void> _go(String text) async {
    final tab = w.active;
    // A loaded tab's page is the one Go loads in, even if a network switch
    // replaces it meanwhile; an unloaded tab gets its page from navigating.
    final loaded = tab?.loadedPage;
    await w.navigate(text);
    final page = loaded ?? tab?.page;
    if (!_disposed && w.error == null && page != null && history) {
      w.api.browserTyped(page.url);
    }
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
    final value = _address.value;
    final atEnd =
        value.selection.isCollapsed &&
        value.selection.baseOffset == value.text.length &&
        value.composing.isCollapsed;
    final typed = _filled(value) ? _fill!.typed : (atEnd ? value.text : null);
    if (_noFill || typed != query || !_addressFocus.hasFocus) return;
    final best = pages.firstOrNull;
    final text = best == null ? null : inlineCompletion(query, best.url);
    _fill = text == null ? null : (typed: query, text: text, url: best!.url);
    final shown = text ?? query;
    if (shown != value.text) {
      _address.value = TextEditingValue(
        text: shown,
        selection: TextSelection(
          baseOffset: query.length,
          extentOffset: shown.length,
        ),
      );
    }
  }
}

/// A Browser tab's bar, at the top of its own pane or at its bottom. Only the
/// selected tab's bar takes input: another pane's tint takes the first click
/// and selects that pane, so these buttons always act on the selected tab. A
/// narrow pane's bar leaves out Go and the PDF zoom, which Enter and a pinch
/// do, and the VPN button's label. The selected tab's bar edits [input];
/// another pane's shows its tab's address.
class BrowserBar extends StatelessWidget {
  const BrowserBar(
    this.workspace,
    this.tab,
    this.input, {
    super.key,
    this.atBottom = false,
  });

  /// The height of a Browser tab's bar beside its page. It is fixed, so a page
  /// keeps its size whichever pane is selected.
  static const height = 46.0;

  final Workspace workspace;
  final WorkspaceTab tab;
  final AddressInput input;

  /// The bar is below its page, so suggestions open upward.
  final bool atBottom;
  Workspace get w => workspace;

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, size) => ClipRect(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10),
        child: Row(children: _barControls(context, wide: size.maxWidth >= 480)),
      ),
    ),
  );

  List<Widget> _barControls(BuildContext context, {required bool wide}) {
    final browser = tab.page?.browser;
    return [
      IconButton(
        tooltip: 'Back',
        onPressed: browser?.canGoBack == true
            ? () => w.browserAction('back')
            : null,
        icon: const Icon(Icons.arrow_back),
      ),
      IconButton(
        tooltip: 'Forward',
        onPressed: browser?.canGoForward == true
            ? () => w.browserAction('forward')
            : null,
        icon: const Icon(Icons.arrow_forward),
      ),
      IconButton(
        tooltip: 'Reload',
        onPressed: () => w.browserAction('reload'),
        icon: const Icon(Icons.refresh),
      ),
      if (vpnTabsOpen && tab.route != BrowserRoute.local)
        _vpnSwitch(tab, label: wide),
      Expanded(
        child: tab == w.active
            ? _AddressField(input, atBottom: atBottom)
            : _addressShown(context),
      ),
      if (wide)
        IconButton(
          tooltip: 'Go',
          onPressed: input.go,
          icon: const Icon(Icons.arrow_forward),
        ),
      if (browser?.blocking case final blocking?) AdBlockShield(blocking),
      ..._readingControls(tab, zoom: wide),
    ];
  }

  /// Another pane's address, drawn as the address field draws it.
  Widget _addressShown(BuildContext context) {
    final url = tab.address;
    final text = url == null || url == 'about:blank' ? '' : url;
    return InputDecorator(
      decoration: _addressDecoration,
      isEmpty: text.isEmpty,
      child: Text(
        text,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: Theme.of(context).textTheme.bodyLarge,
      ),
    );
  }

  /// A quiet icon while the tab uses the device's own network,
  /// a filled "VPN" button while it goes through NordVPN in WSL; without its
  /// label in a narrow bar.
  Widget _vpnSwitch(WorkspaceTab tab, {required bool label}) {
    final on = tab.vpn;
    final tooltip = on
        ? 'VPN on: through NordVPN in WSL'
        : Platform.isWindows
        ? "VPN off: Windows' own network"
        : Platform.isAndroid
        ? "VPN off: the phone's own network"
        : "VPN off: the Mac's own network";
    if (!on) {
      return IconButton(
        tooltip: tooltip,
        onPressed: w.toggleVpn,
        icon: const Icon(Icons.vpn_lock_outlined),
      );
    }
    if (!label) {
      return IconButton.filled(
        tooltip: tooltip,
        onPressed: w.toggleVpn,
        icon: const Icon(Icons.vpn_lock),
      );
    }
    return Tooltip(
      message: tooltip,
      child: FilledButton.icon(
        onPressed: w.toggleVpn,
        icon: const Icon(Icons.vpn_lock, size: 18),
        label: const Text('VPN'),
        style: FilledButton.styleFrom(
          visualDensity: VisualDensity.compact,
          padding: const EdgeInsets.symmetric(horizontal: 10),
        ),
      ),
    );
  }

  /// Desktop only. Zoom for a PDF, which shows in the Mac's own PDF viewer,
  /// and Highlight for the text selected on any page of a Browser tab.
  List<Widget> _readingControls(WorkspaceTab tab, {required bool zoom}) {
    final browser = tab.page?.browser;
    final selection = tab.page?.context?['selection'];
    final selected = selection is String && selection.isNotEmpty;
    return [
      if (zoom && browser?.pdf == true) ...[
        IconButton(
          tooltip: 'Zoom out',
          onPressed: () => w.browserAction('zoomOut'),
          icon: const Icon(Icons.zoom_out),
        ),
        IconButton(
          tooltip: 'Zoom in',
          onPressed: () => w.browserAction('zoomIn'),
          icon: const Icon(Icons.zoom_in),
        ),
        IconButton(
          tooltip: 'Fit to width',
          onPressed: () => w.browserAction('zoomFit'),
          icon: const Icon(Icons.fit_screen),
        ),
      ],
      if (browser?.canHighlight == true)
        IconButton(
          tooltip: selected
              ? 'Highlight the selected text'
              : 'Select text on the page to highlight it',
          onPressed: selected ? () => w.browserAction('highlight') : null,
          icon: const Icon(Icons.border_color),
        ),
    ];
  }
}

/// The selected Browser tab's address field, with the address bar's list
/// below it, or above it at the bottom of the page.
class _AddressField extends StatefulWidget {
  const _AddressField(this.input, {required this.atBottom});
  final AddressInput input;
  final bool atBottom;

  @override
  State<_AddressField> createState() => _AddressFieldState();
}

class _AddressFieldState extends State<_AddressField> {
  // The list's place in the window is always shown, empty while nothing is
  // listed, so a change during a build, as when the selected tab changes,
  // never has to show or hide it.
  final _list = OverlayPortalController();
  late final _changes = Listenable.merge([input, input.controller]);
  AddressInput get input => widget.input;

  @override
  void initState() {
    super.initState();
    _list.show();
  }

  @override
  Widget build(BuildContext context) => OverlayPortal.overlayChildLayoutBuilder(
    controller: _list,
    overlayChildBuilder: (context, layout) => ListenableBuilder(
      listenable: _changes,
      builder: (context, _) =>
          input.listed ? _placed(layout) : const SizedBox.shrink(),
    ),
    child: Focus(
      canRequestFocus: false,
      onKeyEvent: (_, event) => input.key(event),
      // A tap focuses the field as the field's own request, which
      // selectAllOnFocus skips, and the tap has placed the caret by the time
      // onTap runs; so a click that focuses the field selects here.
      child: Listener(
        onPointerDown: (_) => input.pointerDown(),
        child: TextField(
          controller: input.controller,
          focusNode: input.focus,
          decoration: _addressDecoration,
          inputFormatters: [TextInputFormatter.withFunction(input.edited)],
          onTap: input.tapped,
          onSubmitted: (_) => input.submitted(),
        ),
      ),
    ),
  );

  /// The list as wide as the field, below it, or above it at the bottom of
  /// the page, as tall as the room there allows.
  Widget _placed(OverlayChildLayoutInfo layout) {
    final window = layout.overlaySize;
    final field = MatrixUtils.transformRect(
      layout.childPaintTransform,
      Offset.zero & layout.childSize,
    );
    final up = widget.atBottom;
    final room = up ? field.top : window.height - field.bottom;
    return Positioned(
      left: field.left,
      width: field.width,
      top: up ? null : field.bottom + 4,
      bottom: up ? window.height - field.top + 4 : null,
      child: TextFieldTapRegion(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: max(160.0, room - 16)),
          child: AddressList(input),
        ),
      ),
    );
  }
}

/// The address-bar text that completes [typed] with [url] inline, or null
/// when [url], without its scheme and `www.`, does not continue [typed]. The
/// typed characters stay as typed, and a bare site has no trailing `/`.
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

const _addressDecoration = InputDecoration(
  hintText: 'Search or enter a web address',
  isDense: true,
  contentPadding: EdgeInsets.symmetric(horizontal: 14, vertical: 10),
);

/// A page visited in a Browser tab, as the address bar lists it.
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

/// Whether [a] and [b] are the same page, whatever their #fragment.
bool _samePage(String? a, String b) {
  final one = a == null ? null : Uri.tryParse(a), other = Uri.tryParse(b);
  return one != null &&
      other != null &&
      one.removeFragment() == other.removeFragment();
}
