import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:uuid/uuid.dart';

import 'page_surface.dart';
import 'relay_api.dart';
import 'split_layout.dart';
import 'unloaded_page.dart';

export 'unloaded_page.dart';

const _uuid = Uuid();

class WorkspaceTab {
  WorkspaceTab({
    String? id,
    this.appId,
    this.name = 'New tab',
    this.isBrowser = false,
    this.vpn = false,
  }) : id = id ?? _uuid.v4();
  final String id;
  final String? appId;
  final String name;
  String token = _uuid.v4();
  PageSurface? page;
  Json? report;
  String? error;
  final bool isBrowser;
  // See [PageSpec.vpn].
  bool vpn;

  /// Desktop only. The tab whose page opened this one, so that page's next
  /// new tab goes after it. Not saved.
  String? openerId;

  /// A tab without its page, until a reload has loaded it: a restored tab not
  /// yet shown, or (desktop only) a tab unloaded to free its memory.
  UnloadedPage? unloaded;

  /// The reload of an unloaded tab under way.
  Future<void>? reloading;

  // Whether the tab's page is still loading, so it may not unload yet.
  bool _loading = false;

  /// When the tab was last used: shown (alone or as a pane of the shown
  /// split) or read by the agent. Only compares with other tabs' stamps.
  int used = 0;
  String get title => unloaded?.title ?? page?.title ?? name;
  Uint8List? get icon => unloaded?.icon ?? page?.browser?.icon;

  /// Where the tab is: the address an unloaded tab keeps, else its page's.
  String? get address => unloaded?.url ?? page?.url;

  /// The tab's own page, once loaded. While an unloaded tab loads again, or
  /// after a failed network switch left it a start page, the page it holds is
  /// not yet the tab's: there is none to picture, read or record a visit on.
  PageSurface? get loadedPage => unloaded == null ? page : null;

  /// Closes the tab's page, if it has one, and leaves the tab without it.
  void dropPage() {
    page?.dispose();
    page = null;
  }
}

class Workspace extends ChangeNotifier {
  Workspace({
    required this.api,
    required this.deviceId,
    required this.pages,
    this.conversationId,
    this.pendingSession,
    this.storeSession,
    required this.saveConversation,
    this.newestTabFirst = false,
    this.saveNewestTabFirst,
  }) {
    api.recorder = recorder;
  }

  int _uses = 0;
  final recorder = BugRecorder();

  /// The saved session still to restore; null once restored, when the open
  /// tabs are the record.
  Json? pendingSession;
  final Future<void> Function(Json)? storeSession;
  // Saving waits for the first restore attempt, so a start that is offline or
  // still opening tabs cannot replace the previous run's tabs. After that the
  // open tabs are the record: a tab that failed to restore is retried by
  // Reconnect in this run and is not kept for the next one.
  late bool _sessionLoaded = pendingSession == null;
  String? _savedSession;
  Future<void> _sessionWrite = Future.value();
  final _restoredTabs = <int, WorkspaceTab>{};
  bool _starting = false;
  final RelayApi api;
  final String deviceId;
  final PageFactory pages;
  final Future<void> Function(String?) saveConversation;

  /// A tab the user or agent opens moves to the left end of the strip.
  bool newestTabFirst;
  final Future<void> Function(bool)? saveNewestTabFirst;
  final String windowId = _uuid.v4(), browserSessionId = _uuid.v4();
  final tabs = <WorkspaceTab>[];
  List<WorkspaceApp> apps = [];
  ConversationSnapshot? snapshot;
  List<ChatMessage> get messages => snapshot?.messages ?? const [];
  Json provider = {};
  List<Json> bots = [];
  String? selectedBotId;

  /// Thinking effort chosen before the first message; the conversation is
  /// saved with it when that message is sent.
  String? draftEffort;
  String? get effort => conversationId == null
      ? draftEffort
      : snapshot?.conversation?.reasoningEffort;
  Json? get activeBot =>
      bots.where((bot) => bot['id'] == selectedBotId).firstOrNull;
  List<WorkspaceApp> get allowedApps => selectedBotId == null
      ? apps
      : apps
            .where(
              (app) => ((activeBot?['appIds'] as List?) ?? []).contains(app.id),
            )
            .toList();
  WorkspaceTab? active;

  /// Desktop only: the split tab being shown, whose panes include [active].
  SplitTab? shownSplit;

  /// Whether the window is wide enough to show [shownSplit]; narrow windows
  /// show only [active]. The window sets this as it draws.
  bool splitShown = true;

  /// Whether pages show at all; an expanded conversation covers them. The
  /// window sets this as it draws.
  bool pageShown = true;
  String? conversationId, error, status, _commandId;
  bool sending = false, _polling = false, _disposed = false;
  int _manualRevision = 0;
  int presentations = 0;
  bool includeContext = true;
  int _conversationRevision = 0;
  // The text of the last conversation reply drawn.
  String? _snapshotText;
  Timer? _poll;
  final _processed = <String>{};
  final _contextlessRequests = <String, int>{};
  ConversationRun? get running =>
      snapshot?.runs.where((run) => run.status == 'running').firstOrNull;
  bool get busy => sending || running != null;
  String? _lastError, _lastTabError;
  // The poll's own error, kept apart from [error] so that a successful poll
  // never clears an error from something the user did.
  String? pollError;
  void changed() {
    if (_disposed) return;
    final shown = error ?? pollError;
    if (shown != null && shown != _lastError) {
      recorder.add('error', {'message': shown});
    }
    final tabError = active?.error;
    if (tabError != null && tabError != _lastTabError) {
      recorder.add('error', {'tab': active!.title, 'message': tabError});
    }
    _lastError = shown;
    _lastTabError = tabError;
    unawaited(saveSession());
    notifyListeners();
  }

  void _pageChanged(WorkspaceTab tab, bool manualChange) {
    if (manualChange) {
      recorder.action('page changed', {
        'tab': tab.title,
        'url': tab.page?.url,
        'context': tab.page?.context,
      });
      // A tab loading its address again is not the user changing the view.
      if (active == tab && tab.unloaded == null) _manual();
    }
    changed();
  }

  /// Stores the open tabs when they differ from the last save, and completes
  /// when the latest save has been written.
  Future<void> saveSession() {
    if (_sessionLoaded && storeSession != null) {
      final current = session();
      final encoded = jsonEncode(current);
      if (encoded != _savedSession) {
        _savedSession = encoded;
        _sessionWrite = storeSession!(current);
      }
    }
    return _sessionWrite;
  }

  Future<void> start() async {
    if (_starting) return;
    _starting = true;
    _poll?.cancel();
    Future<bool>? restoring;
    try {
      error = null;
      pollError = null;
      await loadConfig();
      await openCurrentConversation();
      // The restore adds and selects the tabs before its first await, so the
      // conversation loads while their pages do.
      if (pendingSession != null) restoring = restoreSession(pendingSession!);
      await refresh();
      _poll = Timer.periodic(
        const Duration(seconds: 1),
        (_) => unawaited(refresh()),
      );
      if (restoring != null) {
        if (await restoring) {
          pendingSession = null;
          _restoredTabs.clear();
        }
        _sessionLoaded = true;
        await saveSession();
      }
    } catch (e) {
      error = e.toString();
      changed();
    } finally {
      if (restoring != null) {
        // After an error, saving still waits for the restore to end.
        await restoring.catchError((_) => false);
        _sessionLoaded = true;
      }
      _starting = false;
    }
  }

  Future<void> loadConfig() async {
    final config = await api.config();
    apps = config.apps;
    provider = config.provider;
    await loadBots();
    changed();
  }

  /// Reads the registered apps again, so places that choose an app show
  /// registration changes without Reconnect. Open tabs are left as they are;
  /// when the backend cannot be reached the current list stays.
  Future<void> refreshApps() async {
    try {
      apps = (await api.config()).apps;
      changed();
    } catch (_) {}
  }

  Future<void> loadBots() async {
    bots = await api.bots();
    changed();
  }

  Future<void> changeEffort(String? effort) async {
    recorder.action('change thinking effort', {'effort': effort});
    if (conversationId == null) {
      draftEffort = effort;
      changed();
      return;
    }
    await api.setEffort(conversationId!, effort);
    await refresh();
  }

  void _manual() {
    _manualRevision++;
    if (_commandId != null) active?.page?.cancel(_commandId!);
    active?.token = _uuid.v4();
  }

  void setNewestTabFirst(bool value) {
    recorder.action('newest tab first', {'on': value});
    newestTabFirst = value;
    unawaited(saveNewestTabFirst?.call(value));
    changed();
  }

  /// Shows [tab]. A split tab shows its panes and selects the one selected
  /// last. A tab in the shown split stays in it unless [alone], as when its
  /// own tab is clicked. [opened] marks a tab the user or agent opened, which
  /// moves to the left end with [newestTabFirst]; restoring, closing and
  /// split changes do not.
  void select(
    WorkspaceTab tab, {
    bool manual = true,
    bool alone = false,
    bool opened = false,
  }) {
    if (opened && newestTabFirst && tabs.remove(tab)) tabs.insert(0, tab);
    if (tab is SplitTab) {
      shownSplit = tab;
      tab = tab.focus;
    } else if (alone || shownSplit?.layout.contains(tab) != true) {
      shownSplit = null;
    }
    shownSplit?.focus = tab;
    if (manual) _manual();
    final token = active?.token ?? tab.token;
    active = tab;
    tab.token = manual ? _uuid.v4() : token;
    for (final shown in shownTabs) {
      shown.used = ++_uses;
      if (shown.unloaded != null) unawaited(_reload(shown));
    }
    changed();
  }

  /// The tabs on screen: the shown split's panes, else the active tab.
  List<WorkspaceTab> get shownTabs => shownSplit?.layout.tabs ?? [?active];

  /// Desktop only. Loaded tabs that may unload now, least recently used
  /// first: off screen, not loading, holding their own page.
  List<WorkspaceTab> get unloadable =>
      tabs.where(_mayUnload).toList()..sort((a, b) => a.used - b.used);

  bool _mayUnload(WorkspaceTab tab) =>
      tab.loadedPage != null &&
      tab.reloading == null &&
      !tab._loading &&
      !shownTabs.contains(tab);

  /// Desktop only. Unloads [tab] to free its page's memory. Like a restored
  /// tab, it keeps what loading it again needs (a Browser tab its address,
  /// an app tab its saved source or view) and loads again when shown or read.
  /// Returns false, changing nothing, when [tab] may not unload now (see
  /// [unloadable]).
  bool unload(WorkspaceTab tab) {
    if (!tabs.contains(tab) || !_mayUnload(tab)) return false;
    recorder.action('unload tab', {'tab': tab.title});
    tab.unloaded = _kept(tab);
    tab.report = null;
    tab.dropPage();
    changed();
    return true;
  }

  /// What [tab] keeps to load its page again, as unloading and the saved
  /// session both need.
  static UnloadedPage _kept(WorkspaceTab tab) =>
      tab.unloaded ??
      UnloadedPage(
        title: tab.title,
        url: tab.page?.url,
        icon: tab.icon,
        source: tab.report?['source'] as Json?,
        view: _viewIntent(tab.page?.context),
      );

  /// Loads an unloaded tab's page again; every caller waits for the same
  /// reload.
  Future<void> _reload(WorkspaceTab tab) =>
      tab.reloading ??= _reloadPage(tab)
          .whenComplete(() => tab.reloading = null);

  /// Loads [tab] again if it is unloaded, for an operation that needs its
  /// page; a failed reload throws the tab's own error.
  Future<void> _requireLoaded(WorkspaceTab tab) async {
    if (tab.unloaded == null) return;
    await _reload(tab);
    if (tab.unloaded != null) throw StateError(tab.error!);
  }

  /// A Browser tab goes back to its address, not counted as a new visit; an
  /// app tab reopens its saved report or view. The tab keeps what it needs
  /// until the page has loaded. After a failure, such as no network just
  /// after waking, it stays unloaded with the error, so showing it again
  /// retries.
  Future<void> _reloadPage(WorkspaceTab tab) async {
    final unloaded = tab.unloaded!;
    tab.error = null;
    // A start page left by a failed network switch.
    tab.dropPage();
    try {
      if (unloaded.source case final source?) {
        tab.report = await api.readSource(source);
      }
      if (await _loadPage(tab)) {
        final url = unloaded.url;
        if (tab.isBrowser) {
          // A tab that never left its start page has nothing to reopen.
          if (url != null && url != 'about:blank') {
            await tab.page!.browser!.navigate(url, restoring: true);
          }
        } else if (tab.report == null && unloaded.view != null) {
          final result = await tab.page!.presentOnCurrentView({
            'id': _uuid.v4(),
            'kind': 'present',
            'intent': unloaded.view,
          });
          if (result['status'] != 'applied') {
            throw StateError(
              result['error'] as String? ?? 'View restoration failed.',
            );
          }
        }
      }
      tab.unloaded = null;
    } catch (e) {
      tab.dropPage();
      tab.error =
          'Could not load ${tab.isBrowser ? unloaded.url : unloaded.title} '
          'again: $e\n'
          'Click the tab to try again.';
    }
    changed();
  }

  /// Shows [tab] on [side] of [target]'s pane, moving it there when it
  /// already has a pane. Without a shown split, this opens a new split tab
  /// with [target]. Without a [side], [tab] takes [target]'s place.
  void dropInSplit(WorkspaceTab tab, WorkspaceTab target, SplitSide? side) {
    if (tab == target || tab is SplitTab) return;
    if (side == null) {
      if (shownSplit == null) return select(tab, alone: true, opened: true);
      return showInPane(target, tab);
    }
    recorder.action('split tabs', {
      'tab': tab.title,
      'target': target.title,
      'side': side.name,
    });
    final shown = shownSplit;
    final layout = (shown?.layout ?? SplitPane(target)).split(
      target,
      tab,
      side,
    );
    if (shown != null) {
      shown.layout = layout as SplitBranch;
    } else {
      final split = SplitTab()
        ..layout = layout as SplitBranch
        ..focus = tab;
      // A new split tab opens where a new tab would.
      newestTabFirst ? tabs.insert(0, split) : tabs.add(split);
      shownSplit = split;
    }
    select(tab);
  }

  /// Shows [tab] in [old]'s pane of the shown split; a tab that already has a
  /// pane there trades places with [old]. Without [tab], a new tab shows there
  /// to choose an app. A new tab that leaves the split closes, as it holds
  /// nothing; any other stays open.
  void showInPane(WorkspaceTab old, [WorkspaceTab? tab]) {
    final split = shownSplit;
    if (split == null || !split.layout.contains(old) || tab == old) return;
    recorder.action('show in pane', {'pane': old.title, 'tab': tab?.title});
    final shown = tab ?? WorkspaceTab();
    if (tab == null) tabs.add(shown);
    split.layout = split.layout.placed(old, shown) as SplitBranch;
    select(shown);
    if (old.appId == null && !split.layout.contains(old)) closeTab(old);
  }

  /// Takes [tab] out of the shown split; its neighbour takes the space. A new
  /// tab that leaves the split closes, as it holds nothing.
  void leaveSplit(WorkspaceTab tab) {
    final split = shownSplit;
    if (split == null || !split.layout.contains(tab)) return;
    if (tab.appId == null) return closeTab(tab);
    recorder.action('leave split', {'tab': tab.title});
    final rest = _leave(split, tab)!;
    if (active == tab || shownSplit == null) {
      select(shownSplit ?? rest.tabs.first);
    } else {
      changed();
    }
  }

  /// Takes [tab] out of [split] and returns what is left; a split left with
  /// one pane closes.
  SplitLayout? _leave(SplitTab split, WorkspaceTab tab) {
    final rest = split.layout.without(tab);
    if (rest is SplitBranch) {
      split.layout = rest;
      if (split.focus == tab) split.focus = rest.tabs.first;
    } else {
      tabs.remove(split);
      if (shownSplit == split) shownSplit = null;
    }
    return rest;
  }

  void _replaceInSplit(WorkspaceTab old, WorkspaceTab tab) {
    for (final split in tabs.whereType<SplitTab>().toList()) {
      if (!split.layout.contains(old)) continue;
      if (split.layout.contains(tab)) {
        _leave(split, old);
      } else {
        split.layout =
            split.layout.replaced(old, SplitPane(tab)) as SplitBranch;
        if (split.focus == old) split.focus = tab;
      }
    }
  }

  /// Moves [tab] to [index] among the tabs, as when its chip is dragged.
  void moveTab(WorkspaceTab tab, int index) {
    if (!tabs.remove(tab)) return;
    recorder.action('move tab', {'tab': tab.title, 'to': index});
    tabs.insert(index.clamp(0, tabs.length), tab);
    changed();
  }

  void newTab() {
    recorder.action('new tab');
    final tab = WorkspaceTab();
    tabs.add(tab);
    select(tab, opened: true);
  }

  void closeTab(WorkspaceTab tab) {
    recorder.action('close tab', {'tab': tab.title});
    if (tab is SplitTab) {
      // Its tabs stay open; the selected one shows alone.
      tabs.remove(tab);
      if (shownSplit == tab) shownSplit = null;
      changed();
      return;
    }
    final shown = shownSplit;
    final partner = shown != null && shown.layout.contains(tab)
        ? shown.layout.without(tab)!.tabs.first
        : null;
    for (final split in tabs.whereType<SplitTab>().toList()) {
      if (split.layout.contains(tab)) _leave(split, tab);
    }
    final index = tabs.indexOf(tab);
    if (active == tab) {
      _manual();
      active = null;
    }
    tabs.remove(tab);
    tab.page?.dispose();
    if (active == null && tabs.isNotEmpty) {
      select(
        shownSplit ?? partner ?? tabs[(index - 1).clamp(0, tabs.length - 1)],
      );
    }
    changed();
  }

  Future<void> chooseApp(
    WorkspaceApp app,
    Future<void> Function(String) showLibrary,
  ) async {
    if (app.opensInLibrary) {
      await showLibrary(app.id);
    } else {
      await openApp(app);
    }
  }

  Future<WorkspaceTab> openApp(
    WorkspaceApp app, {
    bool manual = true,
    bool requireAppView = false,
  }) async {
    final id = app.id;
    if (manual) recorder.action('open app', {'appId': id});
    final blank = active?.appId == null ? active : null;
    final existing = app.isBrowser
        ? null
        : tabs.where((tab) => tab.appId == id).firstOrNull;
    if (existing != null) {
      if (blank != null) {
        tabs.remove(blank);
        _replaceInSplit(blank, existing);
      }
      final report = existing.report ?? existing.unloaded?.source;
      if (existing.error == null && !(requireAppView && report != null)) {
        select(existing, manual: manual, opened: true);
        return existing;
      }
      // A load of its saved report would replace the app view.
      await existing.reloading;
      if (!tabs.contains(existing)) throw StateError('The tab was closed.');
      existing.dropPage();
      existing.error = null;
      existing.report = null;
      existing.unloaded = null;
    }
    final tab =
        existing ??
        WorkspaceTab(
          id: blank?.id,
          appId: id,
          name: app.name,
          isBrowser: app.isBrowser,
        );
    if (existing == null) {
      if (blank == null) {
        tabs.add(tab);
      } else {
        tabs[tabs.indexOf(blank)] = tab;
        _replaceInSplit(blank, tab);
      }
    }
    select(tab, manual: manual, opened: true);
    try {
      await _loadPage(tab);
    } catch (e) {
      tab.error = e.toString();
      changed();
      rethrow;
    }
    return tab;
  }

  /// Desktop only. Opens [url] in a new Browser tab beside tab [openerId],
  /// after the tabs that tab already opened this way (at the left end with
  /// [newestTabFirst]). [show] selects it. Only an http or https address opens
  /// a tab. A refused address or a failed load shows in [error], as a typed
  /// address does.
  Future<void> openInNewTab(
    String openerId,
    String url, {
    required bool vpn,
    required bool show,
  }) async {
    if (!['http', 'https'].contains(Uri.tryParse(url)?.scheme)) return;
    recorder.action('open in new tab', {'show': show});
    final tab =
        WorkspaceTab(
            appId: WorkspaceApp.browserId,
            name: apps.firstWhere((app) => app.isBrowser).name,
            isBrowser: true,
            vpn: vpn,
          )
          ..openerId = openerId
          // Opening counts as use, so the tab limits do not unload it first.
          ..used = ++_uses;
    final last = tabs.lastIndexWhere(
      (tab) => tab.id == openerId || tab.openerId == openerId,
    );
    tabs.insert(newestTabFirst ? 0 : (last < 0 ? tabs.length : last + 1), tab);
    show ? select(tab, opened: true) : changed();
    try {
      if (await _loadPage(tab)) await tab.page!.browser!.navigate(url);
    } catch (e) {
      // A tab closed while it loaded needs no word.
      if (tabs.contains(tab)) error = e.toString();
    }
    changed();
  }

  Future<WorkspaceTab> openSource(
    Json source, {
    Json? focus,
    bool manual = true,
  }) async {
    if (manual) {
      recorder.action('open source', {'source': source, 'focus': focus});
      _manual();
    }
    final revision = _manualRevision;
    final appId = source['appId'] as String;
    final report = await api.readSource(source);
    if (revision != _manualRevision) {
      throw StateError('View changed while opening the source.');
    }
    var tab = tabs.where((tab) => tab.appId == appId).firstOrNull;
    if (tab == null) {
      final blank = active?.appId == null ? active : null;
      tab = WorkspaceTab(
        id: blank?.id,
        appId: appId,
        name: report['source']['title'] as String,
      );
      if (blank != null) {
        tabs[tabs.indexOf(blank)] = tab;
        _replaceInSplit(blank, tab);
      } else {
        tabs.add(tab);
      }
    }
    // A load of its saved page would replace this one.
    await tab.reloading;
    if (!tabs.contains(tab) || revision != _manualRevision) {
      throw StateError('View changed while opening the source.');
    }
    tab.dropPage();
    tab.unloaded = null;
    tab.report = report;
    tab.error = null;
    if (manual) presentations++;
    select(tab, manual: false, opened: true);
    try {
      if (!await _loadPage(tab, revision: revision)) {
        throw StateError('View changed while opening the source.');
      }
      if (focus != null && revision == _manualRevision) {
        final result = await tab.page!.present({
          'id': _uuid.v4(),
          'kind': 'navigate',
          'source': report['source'],
          ...focus,
        });
        if (result['status'] != 'applied') {
          throw StateError(
            result['error'] as String? ?? 'Source focus could not be applied.',
          );
        }
      }
    } catch (e) {
      tab.error = e.toString();
    }
    changed();
    return tab;
  }

  /// Creates [tab]'s page from its app view and report, and waits for it to
  /// load. Returns false, without a page, when the tab was closed or the view
  /// changed after [revision] while the app view was requested.
  Future<bool> _loadPage(WorkspaceTab tab, {int? revision}) async {
    final appId = tab.appId!;
    final report = tab.report;
    final view = tab.isBrowser
        ? null
        : await api.appView(appId, tab.id, source: report?['source']);
    if (!tabs.contains(tab) ||
        (revision != null && revision != _manualRevision)) {
      return false;
    }
    tab.page = pages(
      PageSpec(
        id: tab.id,
        appId: appId,
        name: tab.name,
        sessionId: browserSessionId,
        relayOrigin: api.origin,
        appView: view,
        report: report,
        vpn: tab.vpn,
      ),
      (manualChange) => _pageChanged(tab, manualChange),
    );
    changed();
    tab._loading = true;
    try {
      await tab.page!.ready.timeout(const Duration(seconds: 20));
    } finally {
      tab._loading = false;
    }
    // Loaded, it counts toward the tab limits.
    changed();
    return true;
  }

  /// An unloaded tab loads its address again instead.
  Future<void> browserAction(String action) async {
    recorder.action('browser $action');
    _manual();
    final tab = active;
    try {
      if (tab?.unloaded != null) {
        await _reload(tab!);
      } else {
        await tab?.page?.browser?.browserAction(action);
      }
    } catch (e) {
      error = e.toString();
    }
    changed();
  }

  /// An unloaded tab goes to [text] once a reload under way has ended; after
  /// a failed one it starts afresh there.
  Future<void> navigate(String text) async {
    recorder.action('browser navigate', {'address': text});
    try {
      _manual();
      final tab = active;
      if (tab != null && tab.unloaded != null) {
        await tab.reloading;
        if (tab.unloaded != null) {
          tab.unloaded = null;
          tab.error = null;
          // A start page left by a failed network switch.
          tab.dropPage();
          await _loadPage(tab);
        }
      }
      await tab?.page?.browser?.navigate(text);
      error = null;
    } catch (e) {
      error = e.toString();
    }
    changed();
  }

  /// Reopens the active Browser tab's address in a new
  /// web view on the other network, VPN or the device's own; its back history
  /// is not kept. An unloaded tab keeps its address until the switch loads it.
  Future<void> toggleVpn() async {
    final tab = active;
    // A second click while the new page loads would lose the tab's address.
    if (tab == null || !tab.isBrowser || _switchingVpn) return;
    _switchingVpn = true;
    recorder.action('browser vpn', {'on': !tab.vpn});
    _manual();
    await tab.reloading;
    final url = tab.address;
    tab.dropPage();
    tab.vpn = !tab.vpn;
    try {
      if (await _loadPage(tab) && url != null && url != 'about:blank') {
        await tab.page!.browser!.navigate(url);
      }
      tab.unloaded = null;
      tab.error = null;
      error = null;
    } catch (e) {
      error = e.toString();
    } finally {
      _switchingVpn = false;
    }
    changed();
  }

  bool _switchingVpn = false;

  /// An unloaded tab loads again, off screen, to answer; a read counts as use.
  Future<BrowserSurface> browserTab(String tabId) async {
    final tab = tabs.where((tab) => tab.id == tabId).firstOrNull;
    tab?.used = ++_uses;
    if (tab != null) await _requireLoaded(tab);
    final browser = tab?.page?.browser;
    if (browser == null) {
      throw StateError(tab?.error ?? 'The requested browser tab is closed.');
    }
    return browser;
  }

  /// Desktop only. A Browser tab shown on this device now, for reading and
  /// filling its form: the user must see what the agent fills, so a hidden
  /// tab is refused, not loaded.
  Future<BrowserSurface> shownBrowserTab(String tabId) async {
    if (!pageShown) {
      throw StateError(
        'The expanded conversation covers the page; show the workspace to fill its form.',
      );
    }
    final shown = splitShown ? shownTabs : [?active];
    final tab = shown.where((tab) => tab.id == tabId).firstOrNull;
    if (tab == null || !tab.isBrowser) {
      throw StateError('Open that tab to fill its form.');
    }
    final browser = tab.page?.browser;
    if (browser == null) {
      throw StateError(tab.error ?? 'That tab is still loading; try again.');
    }
    return browser;
  }

  Future<void> send(
    String text, {
    ({String appId, Uint8List bytes})? capture,
    String? selection,
  }) async {
    if (text.trim().isEmpty || busy) return;
    recorder.action('send message', {
      'text': text,
      'tab': active?.title,
      'includeContext': includeContext,
      'capture': capture != null,
    });
    sending = true;
    _choices++;
    error = null;
    changed();
    try {
      final tab = active;
      // A tab loading again answers once its own page is back.
      await tab?.reloading;
      final viewToken = tab?.token;
      final revision = _manualRevision;
      final browser = tab?.page?.browser;
      if (capture != null) {
        if (provider['supportsImageInput'] != true) {
          throw StateError(
            'Choose Claude or OpenAI on a capture-enabled Relay backend to send this image.',
          );
        }
        if (!allowedApps.any((app) => app.id == capture.appId)) {
          throw StateError('This bot cannot access the captured app.');
        }
      }
      final permitted = allowedApps.any((app) => app.id == tab?.appId);
      if (permitted && includeContext) {
        if (browser != null) {
          await browser.read();
        } else {
          await tab?.page?.refreshSelection();
        }
      }
      if (conversationId == null) {
        conversationId = await api.createConversation(
          selectedBotId,
          draftEffort,
        );
        draftEffort = null;
        await _keepConversation(conversationId);
      }
      final context = permitted && includeContext
          ? tab?.page?.messageContext(
              tab.appId!,
              viewToken,
              selection: selection,
            )
          : null;
      final source = context?.savedSource;
      if (source != null) await api.savedReport(source);
      final runId = await api.sendMessage(conversationId!, {
        'text': text.trim(),
        'deviceId': deviceId,
        'tabId': windowId,
        ...?context?.fields,
        if (capture != null)
          'capture': {
            'appId': capture.appId,
            'png': base64Encode(capture.bytes),
          },
      });
      if (context?.anchorsView != true) _contextlessRequests[runId] = revision;
      // A poll that started before the message was sent cannot show the new
      // run, so the workspace would look idle. Wait for it, then fetch again.
      await _inFlight;
      await refresh();
    } catch (e) {
      error = e.toString();
      rethrow;
    } finally {
      sending = false;
      changed();
    }
  }

  Future<void> stop() async {
    if (running == null) return;
    recorder.action('stop reply', {'runId': running!.id});
    if (_commandId != null) active?.page?.cancel(_commandId!);
    try {
      await api.cancelRun(running!.id);
      await refresh();
    } catch (e) {
      error = e.toString();
      changed();
    }
  }

  Future<List<Conversation>> conversations({
    String query = '',
    bool trash = false,
  }) => api.conversations(query: query, trash: trash);

  Future<void> newConversation({String? botId, bool changeBot = false}) async {
    recorder.action('new conversation', {
      'botId': changeBot ? botId : selectedBotId,
    });
    // The conversation is saved when its first message is sent, so an empty
    // one never reaches history or needs cleaning up.
    selectedBotId = changeBot ? botId : selectedBotId;
    await selectConversation(null);
  }

  Future<void> selectConversation(String? id) async {
    recorder.action('open conversation', {'conversationId': id});
    _manual();
    _conversationRevision++;
    conversationId = id;
    draftEffort = null;
    snapshot = null;
    _snapshotText = null;
    status = null;
    error = null;
    // A new chat is not polled, so no later poll would clear this.
    pollError = null;
    changed();
    await _keepConversation(id);
    await refresh();
  }

  /// Saves the conversation on this device, and on the server as the one last
  /// opened on any device.
  Future<void> _keepConversation(String? id) async {
    _choices++;
    if (id != null) {
      _current = id;
      // One write at a time, so the server ends with the latest choice.
      _currentWrite = _currentWrite
          .then((_) => api.setCurrentConversation(id))
          .catchError((_) {});
    }
    await saveConversation(id);
  }

  // The server's last opened conversation as this device last wrote or read
  // it; only a change by another device moves this one.
  String? _current;
  Future<void> _currentWrite = Future.value();
  // Counts this device's own choices of a chat and its sends. A value read
  // from the server while one happened is older than it and is not followed.
  int _choices = 0;

  /// Opens the conversation another device opened last. The app calls this
  /// when it starts and when it returns to the front; meanwhile each device
  /// keeps the conversation it shows, including a new chat not yet saved.
  Future<void> openCurrentConversation() async {
    if (sending) return;
    final choices = _choices;
    try {
      final id = await api.currentConversation();
      if (_disposed || sending || choices != _choices) return;
      if (id == null || id == _current) return;
      _current = id;
      if (id != conversationId) await selectConversation(id);
    } catch (_) {
      // This device's own choice stays.
    }
  }

  Future<void> trashConversation(String id) async {
    recorder.action('trash conversation', {'conversationId': id});
    await api.trashConversation(id);
    if (conversationId == id) await selectConversation(null);
  }

  Future<void> restoreConversation(String id) {
    recorder.action('restore conversation', {'conversationId': id});
    return api.restoreConversation(id);
  }

  Future<void>? _inFlight;
  Future<void> refresh() {
    if (_polling || conversationId == null || _disposed) return Future.value();
    return _inFlight = _refresh();
  }

  Future<void> _refresh() async {
    _polling = true;
    final id = conversationId!;
    final revision = _conversationRevision;
    try {
      final text = await api.conversationText(id);
      if (_disposed || revision != _conversationRevision) return;
      // An unchanged conversation is not decoded or drawn again: on the Mac
      // each redraw tells a Browser page that the mouse is lower than it is.
      if (text == _snapshotText && pollError == null) return;
      _snapshotText = text;
      final next = snapshot = ConversationSnapshot.fromJson(
        jsonDecode(text) as Json,
      );
      selectedBotId = next.conversation?.botId;
      final tool = next.tools
          .where((tool) => tool.status == 'running')
          .lastOrNull;
      final progress = tool?.progress ?? [];
      status = running == null
          ? null
          : progress.isNotEmpty
          ? progress.last['message'] as String?
          : tool?.name ?? 'Thinking…';
      pollError = null;
      changed();
      for (final command in next.commands) {
        if (command.status == 'pending' &&
            command.deviceId == deviceId &&
            command.tabId == windowId &&
            _processed.add(command.id)) {
          await _present(command);
        }
      }
    } catch (e) {
      if (_disposed || revision != _conversationRevision) return;
      if (e is RelayApiException && e.status == 404) {
        conversationId = null;
        snapshot = null;
        _snapshotText = null;
        status = null;
        await saveConversation(null);
        // Polling stops here, so nothing would clear a poll error.
        error = e.toString();
      } else {
        pollError = e.toString();
      }
      changed();
    } finally {
      _polling = false;
    }
  }

  Future<void> _ack(
    ViewCommand command,
    String result, {
    Json? context,
    String? detail,
  }) async {
    await api.acknowledge(command.id, {
      'deviceId': deviceId,
      'tabId': windowId,
      'status': result,
      if (result == 'applied' || (result == 'failed' && context != null))
        'viewToken': active?.token,
      'context': ?context,
      'error': ?detail,
    });
  }

  Future<void> _present(ViewCommand command) async {
    final unchanged = command.expectedViewToken == null
        ? _contextlessRequests[command.runId] == _manualRevision
        : command.expectedViewToken == active?.token;
    if (!unchanged) {
      await _ack(command, 'stale');
      return;
    }
    final revision = _manualRevision;
    recorder.add('agent view command', {'command': command.json});
    presentations++;
    changed();
    _commandId = command.id;
    try {
      if (command.kind == 'navigate') {
        final target = await openSource(command.source!, manual: false);
        if (_manualRevision != revision) {
          await _ack(command, 'stale');
          return;
        }
        if (target.error != null) throw StateError(target.error!);
        final result = await target.page!.present(command.json);
        await _ack(
          command,
          _manualRevision == revision ? result['status'] as String : 'stale',
          detail: result['error'] as String?,
        );
        return;
      }
      var target = active;
      final newSurface =
          target?.appId != command.appId || target?.report != null;
      if (newSurface) {
        final app = apps.where((app) => app.id == command.appId).firstOrNull;
        if (app == null) throw StateError('App is unavailable.');
        target = await openApp(app, manual: false, requireAppView: true);
      }
      if (target != null) await _requireLoaded(target);
      await target?.page?.ready.timeout(const Duration(seconds: 20));
      if (_manualRevision != revision || active != target) {
        await _ack(command, 'stale');
        return;
      }
      // The checks above already turn away a view the user changed, so the
      // page's own generation is the baseline: it still catches a change the
      // page made that has not reached the app yet. The server's value is 0
      // for a request sent without context, which an open page has passed.
      final result = await target!.page!.presentOnCurrentView(command.json);
      if (_manualRevision != revision || active != target) {
        await _ack(command, 'stale');
        return;
      }
      if (result['status'] == 'applied' ||
          (result['status'] == 'failed' && result['context'] != null)) {
        target.token = _uuid.v4();
      }
      await _ack(
        command,
        result['status'] as String,
        context: result['context'] as Json?,
        detail: result['error'] as String?,
      );
    } catch (e) {
      await _ack(
        command,
        _manualRevision != revision ? 'stale' : 'failed',
        detail: e.toString(),
      );
    } finally {
      _commandId = null;
      changed();
    }
  }

  Json session() => {
    'active': switch (shownSplit ?? active) {
      final tab? => tabs.indexOf(tab),
      null => -1,
    },
    'tabs': [
      for (final tab in tabs)
        if (tab is SplitTab)
          {
            'split': tab.layout.toJson(tabs.indexOf),
            'focus': tabs.indexOf(tab.focus),
          }
        else if (_kept(tab) case final kept)
          {
            'id': tab.id,
            'appId': tab.appId,
            'title': kept.title,
            if (tab.vpn) 'vpn': true,
            'url': kept.url,
            'source': kept.source,
            'context': kept.view,
          },
    ],
  };

  // The parts of a page's context that reopen its view. The rest, such as
  // selected text, is not kept.
  static Json? _viewIntent(Json? context) => context == null
      ? null
      : {
          for (final key in ['viewId', 'state', 'targetIds', 'source'])
            if (context[key] != null) key: context[key],
        };

  /// Adds every saved tab unloaded, with its saved title, and selects the
  /// saved active one, which loads; every other tab loads when shown. Returns
  /// whether every saved tab's app was available. [placed] collects the added
  /// tabs by saved index; the start's own restore keeps them for a retry.
  /// The start keeps each tab's saved id, so Relay's tab search still knows
  /// its page; a copy of another device's tabs, with [placed], gets new ids.
  Future<bool> restoreSession(
    Json saved, [
    Map<int, WorkspaceTab>? placed,
  ]) async {
    final restored = placed ?? _restoredTabs;
    final items = (saved['tabs'] as List).cast<Json>();
    var complete = true;
    final splits = <(int, SplitTab, Json)>[];
    for (var index = 0; index < items.length; index++) {
      // A reconnect retries only unfinished tabs, preserving later user changes.
      if (restored.containsKey(index)) continue;
      final item = items[index], id = placed == null ? item['id'] : null;
      if (item['split'] != null) {
        // Its panes are found once every tab is added.
        final split = SplitTab();
        tabs.add(restored[index] = split);
        splits.add((index, split, item));
        continue;
      }
      final appId = item['appId'] as String?;
      if (appId == null) {
        tabs.add(restored[index] = WorkspaceTab(id: id));
        continue;
      }
      final app = apps.where((app) => app.id == appId).firstOrNull;
      if (app == null) {
        complete = false;
        error = 'Could not restore a tab: App $appId is unavailable.';
        continue;
      }
      final existing = app.isBrowser
          ? null
          : tabs.where((tab) => tab.appId == appId).firstOrNull;
      if (existing != null) {
        restored[index] = existing;
        continue;
      }
      // A source tab takes its name from the saved source, so it can open
      // before its report is read.
      final source = item['source'] as Json?;
      final name = source?['title'] as String? ?? app.name;
      final url = item['url'] as String?, saved = item['title'] as String?;
      final site = (Uri.tryParse(url ?? '')?.host ?? '').replaceFirst(
        RegExp(r'^www\.'),
        '',
      );
      final tab =
          WorkspaceTab(
              id: id,
              appId: appId,
              name: name,
              isBrowser: app.isBrowser,
              vpn: item['vpn'] == true,
            )
            ..unloaded = UnloadedPage(
              // A tab saved without its page's title, by an older build or
              // before the page had one, holds only the app's name; the
              // site it shows says more.
              title: saved != null && saved != name
                  ? saved
                  : site.isEmpty
                  ? name
                  : site,
              url: url,
              source: source,
              view: item['context'] as Json?,
            );
      tabs.add(restored[index] = tab);
    }
    // An unavailable tab leaves no pane, and a split left with fewer than two
    // is retried on reconnect.
    for (final (index, split, item) in splits) {
      final placed = <WorkspaceTab>{};
      final layout = SplitLayout.fromJson(item['split'], (index) {
        final tab = restored[index];
        return tab is! SplitTab && tabs.contains(tab) && placed.add(tab!)
            ? tab
            : null;
      });
      if (layout is SplitBranch) {
        split
          ..layout = layout
          ..focus = switch (restored[item['focus']]) {
            final tab? when layout.contains(tab) => tab,
            _ => layout.tabs.first,
          };
      } else {
        tabs.remove(split);
        restored.remove(index);
      }
    }
    final selected = restored[saved['active']] ?? tabs.lastOrNull;
    if (active == null && selected != null && tabs.contains(selected)) {
      select(selected);
    }
    changed();
    await Future.wait([for (final tab in shownTabs) ?tab.reloading]);
    return complete;
  }

  /// The other devices that saved open tabs, most recently updated first; none
  /// when the server cannot be reached.
  Future<List<Json>> otherDevices() async {
    try {
      return [
        for (final device in await api.devices())
          if (device['id'] != deviceId &&
              ((device['tabs'] as Json)['tabs'] as List).isNotEmpty)
            device,
      ];
    } catch (_) {
      return const [];
    }
  }

  /// Opens the tabs another device saved last beside this device's tabs, and
  /// shows the one it showed. An app tab already open here is reused. It is a
  /// copy: neither device's tabs follow the other's afterwards.
  Future<void> openDeviceTabs(Json saved) async {
    recorder.action('open device tabs', {
      'tabs': (saved['tabs'] as List).length,
    });
    // The empty tab they were opened from goes, as when an app is chosen,
    // unless it is a pane of a split.
    final blank =
        active?.appId == null &&
            !tabs.whereType<SplitTab>().any(
              (split) => split.layout.contains(active!),
            )
        ? active
        : null;
    final placed = <int, WorkspaceTab>{};
    final restoring = restoreSession(saved, placed);
    final shown = placed[saved['active']];
    if (shown != null && tabs.contains(shown)) select(shown);
    if (blank != null && tabs.contains(blank) && !placed.containsValue(blank)) {
      closeTab(blank);
    }
    await restoring;
  }

  @override
  void dispose() {
    _disposed = true;
    _poll?.cancel();
    for (final tab in tabs) {
      tab.page?.dispose();
    }
    api.close();
    super.dispose();
  }
}
