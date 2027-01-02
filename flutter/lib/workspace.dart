import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:uuid/uuid.dart';

import 'app_icons.dart';
import 'pages/pages.dart';
import 'relay_api.dart';
import 'split_layout.dart';
import 'unloaded_page.dart';

export 'unloaded_page.dart';

part 'workspace_session.dart';

const _uuid = Uuid();

/// How long a failed poll's error stays in the banner.
const pollErrorShown = Duration(seconds: 3);

/// Desktop only. How a failed load is retried on the desktop: showing the tab
/// again, as Reload does too.
const reloadRetryHint = 'Click the tab to try again.';

class WorkspaceTab {
  WorkspaceTab({
    String? id,
    this.appId,
    this.name = 'New tab',
    this.isBrowser = false,
    this.route = BrowserRoute.device,
  }) : id = id ?? _uuid.v4();
  final String id;
  final String? appId;
  final String name;
  String token = _uuid.v4();
  PageSurface? page;
  Json? report;
  String? error;
  final bool isBrowser;
  BrowserRoute route;
  bool get vpn => route == BrowserRoute.vpn;
  VpnSiteGate? _vpnGate;

  /// Desktop only. The tab whose page opened this one, so that page's next
  /// new tab goes after it. Not saved.
  String? openerId;

  /// A tab without its page, until a reload has loaded it: a restored tab not
  /// yet shown, a tab unloaded to free its memory, or one whose page did not
  /// load.
  UnloadedPage? unloaded;

  /// The reload of an unloaded tab under way.
  Future<void>? reloading;

  /// The tab's page did not load, the first time or again: it keeps what
  /// reloading needs, and showing the tab or reloading it tries again.
  bool get reloadFailed => unloaded != null && error != null;

  /// Whether the tab has a page to reload: a new tab has none.
  bool get canReload => page != null || unloaded != null;

  // Whether the tab's page is still loading, so it may not unload yet.
  bool _loading = false;

  // The last load that [Workspace.openApp] started here, for
  // [Workspace._requireLoaded] to wait for while there is no page yet.
  Future<bool>? _appLoad;

  /// When the tab was last used: shown (alone or as a pane of the shown
  /// split) or read by the agent. Only compares with other tabs' stamps.
  int used = 0;
  String get title => _keeps?.title ?? page?.title ?? name;

  /// The app's own icon ([Workspace.appIcons]); until it is [_appIconKnown],
  /// an unloaded app tab shows the icon kept from before.
  Uint8List? appIcon;
  bool _appIconKnown = false;
  Uint8List? get icon => isBrowser
      ? _keeps?.icon ?? page?.browser?.icon
      : appIcon ?? (_appIconKnown ? null : unloaded?.icon);

  /// Where the tab is: the address it keeps to load, else its page's.
  String? get address => _keeps?.url ?? page?.url;

  // What the tab keeps while it has no page, or a new one that is still empty.
  UnloadedPage? get _keeps =>
      unloaded ??
      (Workspace._pastStart(page?.url) == null ? _opening?.kept : null);

  _Opening? _opening;

  /// The tab's own page, once loaded. While an unloaded tab loads again, the
  /// page it holds is not yet the tab's: there is none to picture, read or
  /// record a visit on.
  PageSurface? get loadedPage => unloaded == null ? page : null;

  void _replaceApp([Json? nextReport]) {
    dropPage();
    unloaded = null;
    report = nextReport;
    error = null;
  }

  /// Waits until [next], now the tab's page, is ready. False when the tab
  /// closed or got another page meanwhile: a closed page never gets ready.
  Future<bool> _attachPage(PageSurface next, VoidCallback changed) async {
    page = next;
    _loading = true;
    changed();
    try {
      // The timeout ends our wait, but the page can still finish loading.
      // Only that same page can clear its timeout after a retry.
      await next.ready
          .then((_) {
            if (page == next && !_loading && error != null) {
              error = null;
              changed();
            }
          })
          .timeout(const Duration(seconds: 20));
    } catch (_) {
      if (page == next) rethrow;
    } finally {
      if (page == next) _loading = false;
    }
    return page == next;
  }

  /// Closes the tab's page, if it has one, and leaves the tab without it. A
  /// load under way ends.
  void dropPage() {
    page?.dispose();
    page = null;
    _loading = false;
    _opening = null;
  }
}

/// A Browser tab's load under way ([Workspace._loadAt]) and what the tab keeps
/// until its page leaves for the address, or a view shows in it.
class _Opening {
  _Opening(this.kept);
  final UnloadedPage kept;
}

class Workspace extends ChangeNotifier {
  Workspace({
    required this.api,
    required this.deviceId,
    required this.pages,
    this.conversationId,
    this.pendingSession,
    this.keptIcon,
    this.storeSession,
    required this.saveConversation,
    this.newestTabFirst = false,
    this.saveNewestTabFirst,
    this.vpnSites,
    this.openTabShowing,
  }) {
    api.recorder = recorder;
  }

  int _uses = 0;
  final recorder = BugRecorder();

  /// The saved session still to restore; null once restored, when the open
  /// tabs are the record.
  Json? pendingSession;

  /// The site or app icon this device kept for the saved tab with this id,
  /// shown until the restored tab loads.
  final Uint8List? Function(String id)? keptIcon;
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

  /// Null where this device opens no VPN tabs.
  final VpnSites? vpnSites;

  /// The open tab that a link a page, chat or an app opens in a new tab goes
  /// to instead ([openInNewTab]); null opens a new tab.
  final WorkspaceTab? Function(Uri url, BrowserRoute route)? openTabShowing;
  bool _vpnSite(Uri url) => vpnSites?.covers(url) ?? false;

  /// The network for a typed address when entered from [from].
  BrowserRoute typedRoute(Uri url, WorkspaceTab? from) => BrowserRoute.of(
    url,
    vpn: from?.vpn == true || _vpnSite(url),
    local: true,
  );

  /// A tab the user or agent opens moves to the left end of the strip.
  bool newestTabFirst;
  final Future<void> Function(bool)? saveNewestTabFirst;
  final String windowId = _uuid.v4(), browserSessionId = _uuid.v4();
  final tabs = <WorkspaceTab>[];
  List<WorkspaceApp> apps = [];

  /// Each app's own icon, read again with [apps]; its tabs show it.
  late final AppIcons appIcons = AppIcons(api.appIcon, () {
    tabs.forEach(_showAppIcon);
    changed();
  });
  WorkspaceTab _showAppIcon(WorkspaceTab tab) => tab
    ..appIcon = appIcons.of(tab.appId)
    .._appIconKnown = appIcons.known(tab.appId);
  ConversationSnapshot? snapshot;
  List<ChatMessage> get messages => snapshot?.messages ?? const [];
  Json provider = {};
  List<Json> bots = [];
  String? selectedBotId;

  /// The project of the conversation shown or about to start. A new one keeps
  /// it, as it keeps the bot.
  ProjectName? project;

  String responseStyle = 'standard';

  /// Thinking effort chosen before the first message; the conversation is
  /// saved with it when that message is sent.
  String? draftEffort;
  String? get effort {
    final value = conversationId == null
        ? draftEffort
        : snapshot?.conversation?.reasoningEffort;
    final choices = provider['effortChoices'] as List?;
    return choices == null || choices.contains(value) ? value : null;
  }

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
  bool _pageShown = true;
  bool get pageShown => _pageShown;
  set pageShown(bool shown) {
    _pageShown = shown;
    _recordFocus();
  }

  WorkspaceTab? get focusedPage => pageShown ? active : null;
  WorkspaceTab? get screenPage => _commandId == null ? focusedPage : null;
  void _recordFocus() => recorder.focus(focusedPage?.appId, focusedPage?.id);
  String? conversationId, error, _commandId;
  bool sending = false, _polling = false, _disposed = false;
  int _manualRevision = 0;
  // As [_manualRevision], but without the changes that pages report: an app
  // also reports the end of the agent's view as one.
  int _userActions = 0;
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
  // Runs from the first of a row of failed polls until one succeeds. A failed
  // poll is most often a short reconnect, as when a phone wakes, so its error
  // goes by itself after [pollErrorShown] and stays away while polls fail.
  Timer? _failingPolls;
  void changed() {
    if (_disposed) return;
    _recordFocus();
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
        'context': RecordingOnly(tab.page?.context),
      });
      // A tab loading its address again, or a page loading its start page,
      // is not the user changing the view.
      if (active == tab && tab.unloaded == null && !tab._loading) {
        _manual(inPage: true);
      }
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
    if (_starting || _disposed) return;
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
      _poll = Timer.periodic(const Duration(milliseconds: 200), (timer) {
        if (busy || timer.tick % 5 == 0) unawaited(refresh());
      });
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
      // Only a start that failed before it polled tries again.
      if (_poll?.isActive != true) {
        _poll = Timer(const Duration(seconds: 1), () => unawaited(start()));
      }
    } finally {
      if (restoring != null) {
        // After an error, saving still waits for the restore to end.
        await restoring.catchError((_) => false);
        _sessionLoaded = true;
        if (!_disposed) changed();
      }
      _starting = false;
    }
  }

  Future<void> loadConfig() async {
    final config = await api.config();
    apps = config.apps;
    unawaited(appIcons.follow(apps));
    provider = config.provider;
    if (conversationId == null) draftEffort = effort;
    await loadBots();
    changed();
  }

  /// Reads the registered apps again, so places that choose an app show
  /// registration changes without Reconnect. Open tabs are left as they are;
  /// when the backend cannot be reached the current list stays.
  Future<void> refreshApps() async {
    try {
      apps = (await api.config()).apps;
      unawaited(appIcons.follow(apps));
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

  /// Moves conversation [id], or with null the one not saved yet, to [next]:
  /// the one the user chose it for, though another may be shown by now.
  Future<void> changeProject(String? id, ProjectName? next) async {
    recorder.action('change project');
    if (id != null) await api.setProject(id, next?.id);
    if (id != conversationId) return;
    project = next;
    changed();
    await refresh();
  }

  /// Takes back a value the agent saved, from its line in the chat, or with
  /// [forGood] forgets one already taken back.
  Future<void> undoMemory(String versionId, {bool forGood = false}) async {
    recorder.action(forGood ? 'forget an undone memory' : 'undo memory');
    final change = forGood ? api.forgetUndone : api.undoMemory;
    await change(versionId).catchError((Object e) {
      error = e.toString();
      changed();
    });
    await refresh();
  }

  void _manual({bool inPage = false}) {
    if (!inPage) _userActions++;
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

  /// Loaded tabs that may unload now, least recently used first: off screen,
  /// not loading, holding their own page.
  List<WorkspaceTab> get unloadable =>
      tabs.where(_mayUnload).toList()..sort((a, b) => a.used - b.used);

  bool _mayUnload(WorkspaceTab tab) =>
      tab.loadedPage != null &&
      tab.reloading == null &&
      !tab._loading &&
      !shownTabs.contains(tab);

  /// Unloads [tab] to free its page's memory. Like a restored tab, it keeps
  /// what loading it again needs (a Browser tab its address, an app tab its
  /// saved source or view) and loads again when shown or read. Returns false,
  /// changing nothing, when [tab] may not unload now (see [unloadable]).
  bool unload(WorkspaceTab tab) {
    if (!tabs.contains(tab) || !_mayUnload(tab)) return false;
    recorder.action('unload tab', {'tab': tab.title});
    _dropKeeping(tab);
    changed();
    return true;
  }

  /// Drops [tab]'s page, keeping what loading it again needs.
  void _dropKeeping(WorkspaceTab tab) {
    tab.unloaded = _kept(tab);
    tab.report = null;
    tab.dropPage();
  }

  /// What [tab] keeps to load its page again, as unloading and the saved
  /// session both need.
  static UnloadedPage _kept(WorkspaceTab tab) =>
      tab._keeps ??
      UnloadedPage(
        title: tab.title,
        url: tab.page?.url,
        icon: tab.icon,
        source: tab.report?['source'] as Json?,
        view: _viewIntent(tab.page?.context),
      );

  // The parts of a page's context that reopen its view. The rest, such as
  // selected text, is not kept.
  static Json? _viewIntent(Json? context) => context == null
      ? null
      : {
          for (final key in ['viewId', 'state', 'targetIds', 'source'])
            if (context[key] != null) key: context[key],
        };

  /// Loads an unloaded tab's page again; every caller waits for the same
  /// reload.
  Future<void> _reload(WorkspaceTab tab) =>
      tab.reloading ??= _reloadPage(tab).whenComplete(() {
        tab.reloading = null;
        changed();
      });

  /// Gives [tab] its page, for an operation that needs it, or throws: an
  /// unloaded tab loads again, and the first page of an app that is still
  /// being fetched is waited for. A failed reload throws the tab's own error.
  Future<void> _requireLoaded(WorkspaceTab tab) async {
    if (tab.unloaded != null) {
      await _reload(tab);
    } else if (tab.page == null) {
      await tab._appLoad;
    }
    if (tab.loadedPage == null) {
      throw StateError(tab.error ?? 'The requested browser tab is closed.');
    }
  }

  /// A Browser tab goes back to its address, not counted as a new visit; an
  /// app tab reopens its saved report or view. The tab keeps what it needs
  /// until the page has loaded. After a failure, such as no network just
  /// after waking, it stays unloaded with the error, so showing it again
  /// retries.
  Future<void> _reloadPage(WorkspaceTab tab) async {
    final unloaded = tab.unloaded!;
    _clearError(tab);
    try {
      if (tab.isBrowser) {
        await _loadAt(tab, restoring: true);
        return;
      }
      if (unloaded.source case final source?) {
        tab.report = await api.readSource(source);
      }
      if (await _loadPage(tab) && tab.report == null && unloaded.view != null) {
        await _restoreView(tab, unloaded.view!);
      }
      tab.unloaded = null;
    } catch (e) {
      tab.dropPage();
      tab.error =
          'Could not load ${tab.isBrowser ? unloaded.url : unloaded.title} '
          'again: $e';
    }
  }

  /// [tab] tries again: its error goes, also from the banner.
  void _clearError(WorkspaceTab tab) {
    if (tab.error != null && error == tab.error) error = null;
    tab.error = null;
  }

  /// Loads Browser [tab] in a new page at [url], else at its own address. When
  /// the load fails with the page still empty, as offline, the tab keeps the
  /// address without a page, as a failed reload leaves it. Any other page
  /// stays: a slow one can still finish. A [standIn] stays empty for a view to
  /// load in, and the tab keeps its own address until then ([_endStandIn]).
  /// A [restoring] load leaves the tab after a failure to its caller. [prepare]
  /// gets the page before it leaves. Returns this load; null, without a word,
  /// when closing, unloading or loading the tab again has ended it.
  Future<_Opening?> _loadAt(
    WorkspaceTab tab, {
    String? url,
    bool restoring = false,
    bool standIn = false,
    void Function(BrowserSurface page)? prepare,
  }) async {
    final next = url == null ? tab.address : '${browserAddress(url)}';
    final kept = next == tab.address
        ? _kept(tab)
        : UnloadedPage(title: tab.name, url: next);
    final address = standIn ? null : url ?? _pastStart(kept.url);
    tab.dropPage();
    final opening = tab._opening = _Opening(kept);
    _clearError(tab);
    if (!restoring) tab.unloaded = null;
    var asked = false;
    try {
      final startPage = address == null && !standIn;
      if (!await _loadPage(tab, startPage: startPage)) return null;
      if (tab._opening != opening) return null;
      if (address != null) {
        final page = tab.page!.browser!;
        prepare?.call(page);
        asked = true;
        await page.navigate(address, restoring: restoring);
        if (tab._opening != opening) return null;
        tab._opening = null;
      }
      tab.unloaded = null;
      return opening;
    } catch (e) {
      if (tab._opening != opening) return null;
      final page = tab.page;
      if (restoring ||
          // Only slow: on Windows its url waits for the site's answer.
          asked && e is TimeoutException ||
          _pastStart(kept.url) == null ||
          _pastStart(page?.url) != null &&
              !(page!.browser!.loadFailed && page.browser!.empty)) {
        rethrow;
      }
      tab.dropPage();
      tab.unloaded = kept;
      // The banner shows the same words, so that [_clearError] knows them.
      throw tab.error = 'Could not load ${kept.url}: $e';
    }
  }

  /// Puts [tab] back at its own address when the view its page [standIn] was
  /// for showed nothing there.
  void _endStandIn(WorkspaceTab tab, _Opening? standIn) {
    if (standIn == null || tab._opening != standIn) return;
    if (!tab.page!.browser!.empty) {
      tab._opening = null;
      return;
    }
    tab.dropPage();
    tab.unloaded = standIn.kept;
    if (shownTabs.contains(tab)) unawaited(_reload(tab));
  }

  /// The address [url] of a Browser tab that has left its start page.
  static String? _pastStart(String? url) => url == 'about:blank' ? null : url;

  /// Shows an app tab's saved [view] on its loaded page. When the app cannot
  /// show it, as when its own data cannot be reached yet after waking or a
  /// network change, the page stays on the app's own screen, as a new tab of
  /// the app opens. An error in the page's place would come back on every
  /// retry, which meets the same failure, until the tab was closed.
  Future<void> _restoreView(WorkspaceTab tab, Json view) async {
    Object failure;
    try {
      final result = await tab.page!.presentOnCurrentView({
        'id': _uuid.v4(),
        'kind': 'present',
        'intent': view,
      });
      // Stale: something newer, such as the user's own click or key in the
      // page, came first; the loaded page shows that instead.
      if (['applied', 'stale'].contains(result['status'])) return;
      failure = result['error'] ?? 'View restoration failed.';
    } catch (e) {
      failure = e;
    }
    recorder.add('error', {
      'tab': tab.title,
      'message': 'Could not show the saved view: $failure',
    });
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
    tab.dropPage();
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

  WorkspaceApp? get reportHandler =>
      apps.where((app) => app.reportHandler).firstOrNull;

  /// Opens the app [appId] at the view [intent] names, as the app is now. It
  /// is the user's own press: what the agent was showing ends. Of the server it
  /// asks only the page of a new tab, so no other device moves. When the user
  /// opens something else before the app answers, it ends without an error.
  Future<void> openView(String appId, Json intent) async {
    final app = apps.where((a) => a.id == appId).firstOrNull;
    if (app == null) throw StateError('The linked app is unavailable.');
    recorder.action('open view', {'appId': appId, 'intent': intent});
    _manual();
    final action = _userActions;
    bool wanted() => action == _userActions;
    presentations++;
    changed();
    final WorkspaceTab tab;
    final Json result;
    try {
      tab = await openApp(app, manual: false, requireAppView: true);
      await _requireLoaded(tab);
      final page = tab.page!;
      await page.ready.timeout(const Duration(seconds: 20));
      result = await page.presentOnCurrentView({
        'id': _uuid.v4(),
        'kind': 'present',
        'intent': intent,
      }, wanted: wanted);
    } catch (_) {
      if (!wanted()) return;
      rethrow;
    }
    if (result['status'] == 'applied' || !wanted() || tab != active) return;
    throw StateError(
      result['error']?.toString() ?? 'The app could not open this.',
    );
  }

  /// Shows [app] in its open tab, else in a new one, which takes a blank tab's
  /// place. A Browser tab is always new, on [route]; without [startPage] it has
  /// no page yet, for [openTyped] to load one.
  Future<WorkspaceTab> openApp(
    WorkspaceApp app, {
    bool manual = true,
    bool requireAppView = false,
    BrowserRoute route = BrowserRoute.device,
    bool startPage = true,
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
      final action = _userActions;
      await existing.reloading;
      if (!tabs.contains(existing) || action != _userActions) {
        throw StateError('The view changed while the app was opening.');
      }
      existing._replaceApp();
    }
    final tab =
        existing ??
        WorkspaceTab(
          id: blank?.id,
          appId: id,
          name: app.name,
          isBrowser: app.isBrowser,
          route: route,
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
    if (!startPage) return tab;
    try {
      await (tab._appLoad = _loadPage(tab));
    } catch (e) {
      // Not when a source has taken the tab over by now.
      if (tab.report == null) _openFailed(tab, e);
      changed();
      rethrow;
    }
    return tab;
  }

  /// Desktop only. Opens [url] in a new Browser tab beside tab [openerId],
  /// after the tabs that tab already opened this way (at the left end with
  /// [newestTabFirst]), on the route [BrowserRoute.of] gives [vpn] and
  /// [local]. [show] selects it. Only an http or https address opens a tab. A
  /// refused address or a failed load shows in [error], as a typed address
  /// does. A tab [openedBy] a page closes when its ad blocker says so. When
  /// [openTabShowing] names an open tab, nothing opens; [show] selects it.
  Future<void> openInNewTab(
    String openerId,
    String url, {
    required bool vpn,
    required bool local,
    required bool show,
    Uri? openedBy,
  }) async {
    final address = Uri.tryParse(url);
    if (address == null || !['http', 'https'].contains(address.scheme)) return;
    vpn = vpn || _vpnSite(address);
    final route = BrowserRoute.of(address, vpn: vpn, local: local);
    final open = openTabShowing?.call(address, route);
    recorder.action('open in new tab', {
      'show': show,
      'url': url,
      if (openedBy != null) 'openedBy': '$openedBy',
      if (open != null) 'openTab': true,
    });
    if (open != null) return show ? select(open) : null;
    final tab =
        WorkspaceTab(
            appId: WorkspaceApp.browserId,
            name: apps.firstWhere((app) => app.isBrowser).name,
            isBrowser: true,
            route: route,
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
      await _loadAt(
        tab,
        url: url,
        prepare: (page) {
          if (openedBy == null) return;
          page.blocking?.openedBy(openedBy, () {
            if (tabs.contains(tab)) closeTab(tab);
          });
        },
      );
    } catch (e) {
      error = e.toString();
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
    tab._replaceApp(report);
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
      // Not when the tab shows something else by now, as a link's view.
      if (tab.report == report) _openFailed(tab, e);
    }
    changed();
    return tab;
  }

  /// Without a page, [tab] is left as a failed reload leaves it, so the same
  /// ways load it again. A page that is only slow stays: it can still finish.
  void _openFailed(WorkspaceTab tab, Object failure) {
    if (tab.page == null) tab.unloaded = _kept(tab);
    tab.error = failure.toString();
  }

  /// Creates [tab]'s page from its app view and report, and waits for it to
  /// load. Returns false when the tab closed or got another page meanwhile, or
  /// the view changed after [revision] before it had one. A Browser tab
  /// that loads an address ([_loadAt]) has no [startPage].
  Future<bool> _loadPage(
    WorkspaceTab tab, {
    int? revision,
    bool startPage = true,
  }) async {
    final appId = tab.appId!;
    _showAppIcon(tab);
    final report = tab.report;
    final view = tab.isBrowser
        ? null
        : await api.appView(appId, tab.id, source: report?['source']);
    if (!tabs.contains(tab) ||
        tab.report != report ||
        (revision != null && revision != _manualRevision)) {
      return false;
    }
    final page = pages(
      PageSpec(
        id: tab.id,
        appId: appId,
        name: tab.name,
        sessionId: browserSessionId,
        relayOrigin: api.origin,
        appView: view,
        report: report,
        route: tab.route,
        vpnGate: tab._vpnGate =
            tab.isBrowser && tab.route == BrowserRoute.device
            ? vpnSites?.gate((url) => _toVpn(tab, url))
            : null,
        startPage: startPage,
      ),
      (manualChange) => _pageChanged(tab, manualChange),
    );
    final attached = await tab._attachPage(page, changed);
    // Loaded, it counts toward the tab limits.
    changed();
    return attached;
  }

  /// Goes one step back in the shown page, a website or an app. An unloaded
  /// Browser tab loads its address again instead; an app that is still
  /// reopening its saved view goes back, which ends the reopening.
  Future<void> goBack() async {
    recorder.action('go back');
    _manual();
    final tab = active;
    try {
      if (tab != null && tab.isBrowser && tab.unloaded != null) {
        await _reload(tab);
      } else {
        await tab?.page?.goBack();
      }
    } catch (e) {
      error = e.toString();
    }
    changed();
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

  /// Loads the shown tab's page again. A Browser page reloads itself; an app
  /// tab gets a new page that reopens its view or report as it is now, as an
  /// unloaded tab does when shown. A page still loading is left alone.
  Future<void> reload() async {
    final tab = active;
    if (tab == null || tab.isBrowser || tab.loadedPage == null) {
      return browserAction('reload');
    }
    if (tab._loading) return;
    recorder.action('reload app', {'tab': tab.title});
    _manual();
    _dropKeeping(tab);
    changed();
    await _reload(tab);
  }

  /// Opens [text], an address or a search the user typed or picked, in the
  /// selected Browser tab; when another kind of tab is selected, or none, in
  /// a new Browser tab, which takes a blank tab's place ([openApp]). A tab
  /// whose route [text] does not fit, such as a local address in a normal
  /// tab, gets a new page on the route that does ([BrowserRoute.of]). An
  /// unloaded tab, once a reload under way has ended, and one still at its
  /// start page get a new page too, so that a failed load keeps the address
  /// ([_loadAt]). The page it lands on counts as typed in the Browser history.
  /// A refused address or a failed load shows in [error]. With [newTab] it
  /// opens in a new Browser tab in any case.
  Future<void> openTyped(
    String text, {
    bool newTab = false,
    BrowserRoute? newRoute,
  }) async {
    recorder.action('browser navigate', {
      'address': RecordingOnly.typed(text),
      if (newTab) 'newTab': true,
    });
    try {
      _manual();
      final address = browserAddress(text);
      var tab = newTab || active?.isBrowser != true ? null : active;
      // The network may be switched during the wait, so its route comes after.
      if (tab?.unloaded != null) await tab!.reloading;
      final route = newRoute ?? typedRoute(address, tab);
      tab ??= await openApp(
        apps.firstWhere((app) => app.isBrowser),
        route: route,
        startPage: false,
      );
      PageSurface? page;
      if (route != tab.route ||
          tab.unloaded != null ||
          _pastStart(tab.page?.url) == null) {
        // Another load that took the tab over speaks for itself.
        if (await _reroute(tab, route, url: text) == null) return;
      } else {
        // A load still under way in this page ends. The page stays the one
        // this loads in, even if a network switch replaces it meanwhile.
        tab._opening = null;
        page = tab.page;
        await page?.browser?.navigate(text);
      }
      error = null;
      if ((page ?? tab.page)?.typedUrl case final url?) api.browserTyped(url);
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
    // A second click while the new page loads is not another switch.
    if (tab == null || !tab.isBrowser || _switchingVpn) return;
    _switchingVpn = true;
    recorder.action('browser vpn', {'on': !tab.vpn});
    _manual();
    try {
      final route = tab.vpn ? BrowserRoute.device : BrowserRoute.vpn;
      if (await _reroute(tab, route) != null) error = null;
    } catch (e) {
      error = e.toString();
    } finally {
      _switchingVpn = false;
    }
    changed();
  }

  bool _switchingVpn = false;

  /// Moves normal Browser [tab] to VPN at [url], a listed VPN site its page
  /// was about to load.
  Future<void> _toVpn(WorkspaceTab tab, String url) async {
    if (!tabs.contains(tab) || tab.route != BrowserRoute.device) return;
    recorder.action('browser vpn site', {'url': url});
    try {
      if (await _reroute(tab, BrowserRoute.vpn, url: url) != null) error = null;
    } catch (e) {
      error = e.toString();
    }
    changed();
  }

  /// Gives Browser [tab] a new page on [route] at [url], else at its own
  /// address ([_loadAt]); its back history is not kept. After a failure it
  /// stays on [route], since a VPN tab never falls back to the normal network.
  Future<_Opening?> _reroute(
    WorkspaceTab tab,
    BrowserRoute route, {
    String? url,
    bool standIn = false,
  }) async {
    // Without a reload it goes on at once: a gap would let another switch in.
    if (tab.reloading case final reload?) await reload;
    tab.route = route;
    return _loadAt(tab, url: url, standIn: standIn);
  }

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
  /// filling its form or copying its images: the user must see what the
  /// agent fills or copies, so a hidden tab is refused, not loaded.
  Future<BrowserSurface> shownBrowserTab(String tabId) async {
    if (!pageShown) {
      throw StateError(
        'The expanded conversation covers the page; show the workspace first.',
      );
    }
    final shown = splitShown ? shownTabs : [?active];
    final tab = shown.where((tab) => tab.id == tabId).firstOrNull;
    if (tab == null || !tab.isBrowser) {
      throw StateError('Show that tab on screen first.');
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
      'text': RecordingOnly.typed(text),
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
            'This model takes no pictures. Choose deepseek-flash, Claude or OpenAI to send this image.',
          );
        }
        if (!allowedApps.any((app) => app.id == capture.appId)) {
          throw StateError('This bot cannot access the captured app.');
        }
      }
      final permitted =
          browser?.routeReady != false &&
          allowedApps.any((app) => app.id == tab?.appId);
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
          effort,
          project?.id,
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
        if (responseStyle != 'standard') 'responseStyle': responseStyle,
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

  Future<void> pinConversation(String id, bool pinned) {
    recorder.action('pin conversation', {
      'conversationId': id,
      'pinned': pinned,
    });
    return api.pinConversation(id, pinned);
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
      if (_failingPolls != null) {
        _failingPolls!.cancel();
        _failingPolls = null;
        // The connection is back: what it kept from loading on screen loads.
        for (final tab in shownTabs) {
          if (tab.reloadFailed) unawaited(_reload(tab));
        }
      }
      // An unchanged conversation is not decoded or drawn again: on the Mac
      // each redraw tells a Browser page that the mouse is lower than it is.
      if (text == _snapshotText && pollError == null) return;
      _snapshotText = text;
      final next = snapshot = ConversationSnapshot.fromJson(
        jsonDecode(text) as Json,
      );
      selectedBotId = next.conversation?.botId;
      project = next.conversation?.project;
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
        await saveConversation(null);
        // Polling stops here, so nothing would clear a poll error.
        error = e.toString();
      } else if (_failingPolls == null) {
        pollError = e.toString();
        _failingPolls = Timer(pollErrorShown, () {
          pollError = null;
          changed();
        });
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
    _commandId = command.id;
    presentations++;
    changed();
    var target = active;
    // The empty page that waits for the view, in place of the tab's address.
    _Opening? standIn;
    bool wanted() => _manualRevision == revision && active == target;
    Future<bool> overtaken() async {
      if (wanted()) return false;
      await _ack(command, 'stale');
      return true;
    }

    try {
      if (command.kind == 'navigate') {
        final opened = await openSource(command.source!, manual: false);
        if (_manualRevision != revision) {
          await _ack(command, 'stale');
          return;
        }
        if (opened.error != null) throw StateError(opened.error!);
        final result = await opened.page!.present(command.json);
        await _ack(
          command,
          _manualRevision == revision ? result['status'] as String : 'stale',
          detail: result['error'] as String?,
        );
        return;
      }
      // The agent never moves a local tab: its page goes to a new tab.
      final newSurface =
          target?.appId != command.appId ||
          target?.report != null ||
          target?.route == BrowserRoute.local;
      if (newSurface) {
        final app = apps.where((app) => app.id == command.appId).firstOrNull;
        if (app == null) throw StateError('App is unavailable.');
        target = await openApp(app, manual: false, requireAppView: true);
      }
      final url = (command.intent?['state'] as Map?)?['url'];
      if (url is String && target!.isBrowser) {
        await target.reloading;
        if (await overtaken()) return;
        // An address that does not load must not keep the agent from another.
        if (target.reloadFailed) {
          standIn = await _reroute(target, target.route, standIn: true);
          if (await overtaken()) return;
        }
      }
      if (target != null) await _requireLoaded(target);
      await target?.page?.ready.timeout(const Duration(seconds: 20));
      if (await overtaken()) return;
      // A listed VPN site the agent opens moves the tab to VPN first, as a
      // link does; the view then loads it on the new page.
      // Asked of the address the page will load, as typed text becomes one.
      if (url is String &&
          target!._vpnGate?.enters('${browserAddress(url)}') == true) {
        standIn = await _reroute(target, BrowserRoute.vpn, standIn: true);
        if (await overtaken()) return;
      }
      // The checks above already turn away a view the user changed, so the
      // page's own generation is the baseline: it still catches a change the
      // page made that has not reached the app yet. The server's value is 0
      // for a request sent without context, which an open page has passed.
      final result = await target!.page!.presentOnCurrentView(
        command.json,
        wanted: wanted,
      );
      if (await overtaken()) return;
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
      if (target != null) _endStandIn(target, standIn);
      changed();
    }
  }

  @override
  void dispose() {
    _disposed = true;
    _poll?.cancel();
    _failingPolls?.cancel();
    for (final tab in tabs) {
      tab.dropPage();
    }
    api.close();
    super.dispose();
  }
}
