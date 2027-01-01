import 'dart:async';
import 'dart:convert';
import 'dart:io' show Directory, Platform;

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uuid/uuid.dart';

import 'address_switching.dart';
import 'agent_cues.dart';
import 'agent_screen.dart';
import 'agent_steps.dart';
import 'android_crash_reports.dart';
import 'android_frame_rate.dart';
import 'android_full_screen.dart';
import 'android_late_drawing.dart';
import 'android_screen_notes.dart';
import 'area_capture.dart';
import 'back_swipe.dart';
import 'chat_dock.dart';
import 'chat_composer.dart';
import 'chat_panel.dart';
import 'conversation_list.dart';
import 'desktop_bar.dart';
import 'page_press.dart';
import 'page_stack.dart';
import 'pages/pages.dart';
import 'previous_tab.dart';
import 'phone_bar.dart';
import 'phone_bar_hiding.dart';
import 'phone_keyboard.dart';
import 'phone_reload.dart';
import 'browser_connection.dart';
import 'relay_api.dart';
import 'relay_keys.dart';
import 'report_pictures.dart';
import 'shown_page_traces.dart';
import 'workspace.dart';
import 'workspace_menu.dart';
import 'app_library.dart';
import 'app_updates.dart';
import 'workspace_style.dart';
import 'workspace_tabs.dart';
import 'tab_files.dart';
import 'tab_icons.dart';
import 'tab_key_feedback.dart';
import 'tab_keys.dart';
import 'tab_memory.dart';
import 'tab_picks.dart';
import 'tab_pictures.dart';
import 'tab_preview.dart';
import 'tab_search.dart';
import 'tab_unloading.dart';
import 'toolbar_search.dart';
import 'top_bar_hiding.dart';
import 'window_capture.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  if (Platform.isWindows) {
    final support = await getApplicationSupportDirectory();
    await registerWindowsWebView('${support.path}\\WebView2');
  }
  if (Platform.isMacOS) {
    listenForPagePresses();
    sendRelayKeys();
  }
  final prefs = await SharedPreferences.getInstance();
  final device = prefs.getString('device') ?? const Uuid().v4();
  await prefs.setString('device', device);
  // Open tabs. The key keeps its first name, from when only an update restart
  // saved them, so tabs survive updating from or returning to an older build.
  final session = prefs.getString('updateSession');
  // One upload at a time, so the server keeps the latest tabs; a failure only
  // leaves its copy older.
  var tabsUpload = Future<void>.value();
  final api = RelayApi(relayOrigin);
  // Desktop only: highlights, the page trace and ad blocking.
  final desktop = Platform.isMacOS || Platform.isWindows;
  final messenger = GlobalKey<ScaffoldMessengerState>();
  final downloads = desktop || Platform.isAndroid
      ? BrowserDownloads(messenger)
      : null;
  final adBlock = desktop ? (BrowserAdBlock(api, prefs)..start()) : null;
  // Shown to the user's other devices beside the tabs this one saves.
  final deviceName = Platform.isMacOS
      ? 'Mac'
      : Platform.isWindows
      ? 'Windows PC'
      : Platform.operatingSystem;
  final tabSearch = TabSearch(api, picks: TabPicks(prefs));
  final vpnSites = vpnTabsOpen ? (VpnSites(api, prefs)..refresh()) : null;
  // An app's Ask button, heard by the shell once it is built.
  final asks = StreamController<void>.broadcast();
  late final Workspace workspace;
  late final TabIcons tabIcons;
  late final TabFiles backForwardLists;
  final addressSwitching = AddressSwitching(prefs, setLinksOpenTabs);
  workspace = Workspace(
    api: api,
    deviceId: device,
    pages: (spec, changed) {
      final page = createWebPage(
        spec,
        changed,
        history: api,
        records: desktop ? api : null,
        appRecorder: api.recorder,
        downloads: downloads,
        adBlock: adBlock,
        onRead: tabSearch.pageRead,
        openInNewTab: workspace.openInNewTab,
        backForwardLists: backForwardLists,
        onAsk: () => asks.add(null),
      );
      if (Platform.isAndroid) page.recordTouches(workspace.recorder);
      return page;
    },
    conversationId: prefs.getString('conversation'),
    pendingSession: session == null ? null : jsonDecode(session) as Json,
    // Asked only by the restore, which starts after tabIcons opens.
    keptIcon: (id) => tabIcons.kept(id),
    storeSession: (session) async {
      await prefs.setString('updateSession', jsonEncode(session));
      tabsUpload = tabsUpload
          .then((_) => api.saveDeviceTabs(device, deviceName, session))
          .catchError((_) {});
    },
    saveConversation: (id) async {
      if (id == null) {
        await prefs.remove('conversation');
      } else {
        await prefs.setString('conversation', id);
      }
    },
    newestTabFirst: prefs.getBool('newestTabFirst') ?? false,
    saveNewestTabFirst: (value) async {
      await prefs.setBool('newestTabFirst', value);
    },
    vpnSites: vpnSites,
    openTabShowing: (url, route) =>
        addressSwitching.tabShowing(workspace, url, route),
  );
  final support = (await getApplicationSupportDirectory()).path;
  tabIcons = await TabIcons.open(workspace, Directory('$support/tab-icons'));
  backForwardLists = await TabFiles.open(
    workspace,
    () => workspace.sessionTabIds,
    Directory('$support/tab-back-forward'),
    'list',
  );
  final tabPictures = desktop
      ? await TabPictures.open(workspace, Directory('$support/tab-pictures'))
      : null;
  final tabKeys = Platform.isMacOS || Platform.isWindows
      ? TabKeys(workspace, prefs)
      : null;
  final tabUnloading = TabUnloading(
    workspace,
    prefs,
    readMemory: desktop ? readMemory : null,
    beforeUnload: tabPictures?.keep,
    keepOpen: (tab) => tabKeys?.numberOf(tab) != null,
  );
  final tabMemory = desktop
      ? TabMemory(
          readMemory,
          () => [for (final tab in workspace.tabs) ?tab.page],
        )
      : null;
  final topBar = Platform.isMacOS || Platform.isWindows
      ? TopBarHiding(prefs)
      : null;
  final fullScreen = Platform.isAndroid ? FullScreen(prefs) : null;
  final connection = BrowserConnection(
    api.origin,
    workspace.browserSessionId,
    workspace.browserTab,
    workspace.shownBrowserTab,
    (_) => workspace.changed(),
    windowId: workspace.windowId,
    screen: workspace.agentScreen,
  );
  unawaited(connection.connect());
  final agentCues = AgentCues(workspace);
  ReportPictures(workspace);
  ShownPageTraces(workspace);
  if (Platform.isAndroid) noteScreenOnAndroid(workspace.recorder);
  final frameRate = Platform.isAndroid
      ? FrameRate(prefs, noteLateDrawingOnAndroid(workspace.recorder))
      : null;
  workspace.recorder.keepRecent();
  final updates = await AppUpdates.create(
    Uri.parse(
      const String.fromEnvironment(
        'RELAY_UPDATE_URL',
        defaultValue: String.fromEnvironment(
          'RELAY_URL',
          defaultValue: 'http://127.0.0.1:3250',
        ),
      ),
    ),
  );
  runApp(
    RelayApp(
      workspace: workspace,
      updates: updates,
      initialDraft: prefs.getString('draft') ?? '',
      initialChatWidth: prefs.getDouble('chatWidth') ?? .30,
      saveChatWidth: (width) async {
        await prefs.setDouble('chatWidth', width);
      },
      initialChatOpen: prefs.getBool('chatOpen') ?? true,
      saveChatOpen: (open) async {
        await prefs.setBool('chatOpen', open);
      },
      saveDraft: (text) async {
        await prefs.setString('draft', text);
      },
      initialThemeMode:
          ThemeMode.values.asNameMap()[prefs.getString('themeMode')] ??
          ThemeMode.system,
      saveThemeMode: (mode) async {
        await prefs.setString('themeMode', mode.name);
      },
      onClose: () {
        agentCues.dispose();
        connection.close();
      },
      messenger: messenger,
      downloads: desktop ? downloads : null,
      addressSwitching: addressSwitching,
      tabSearch: tabSearch,
      tabUnloading: tabUnloading,
      tabMemory: tabMemory,
      tabPictures: tabPictures,
      tabKeys: tabKeys,
      topBar: topBar,
      fullScreen: fullScreen,
      frameRate: frameRate,
      phoneBar: Platform.isAndroid ? PhoneBarHiding() : null,
      asks: asks.stream,
    ),
  );
  unawaited(workspace.start());
  if (Platform.isAndroid) {
    unawaited(
      reportCrashesOnAndroid(
        api,
        prefs,
        deviceId: device,
        workspace: session == null ? null : jsonDecode(session) as Json,
      ),
    );
  }
}

class RelayApp extends StatefulWidget implements MenuOwners {
  const RelayApp({
    super.key,
    required this.workspace,
    this.initialDraft = '',
    this.initialChatWidth = .30,
    this.saveChatWidth,
    this.initialChatOpen = true,
    this.saveChatOpen,
    required this.saveDraft,
    this.initialThemeMode = ThemeMode.system,
    this.saveThemeMode,
    this.onClose,
    this.updates,
    this.messenger,
    this.downloads,
    this.addressSwitching,
    this.tabSearch,
    this.tabUnloading,
    this.tabMemory,
    this.tabPictures,
    this.tabKeys,
    this.topBar,
    this.fullScreen,
    this.frameRate,
    this.phoneBar,
    this.asks,
  });
  final Workspace workspace;
  final String initialDraft;
  final double initialChatWidth;
  final Future<void> Function(double)? saveChatWidth;
  final bool initialChatOpen;
  final Future<void> Function(bool)? saveChatOpen;
  final Future<void> Function(String) saveDraft;
  final ThemeMode initialThemeMode;
  final Future<void> Function(ThemeMode)? saveThemeMode;
  final VoidCallback? onClose;
  @override
  final AppUpdates? updates;

  /// Shows notices from outside the widget tree, such as downloads'.
  final GlobalKey<ScaffoldMessengerState>? messenger;

  /// Desktop only. Gives images copied into the chat their Save button.
  final BrowserDownloads? downloads;

  /// Device-local experimental address switching.
  @override
  final AddressSwitching? addressSwitching;

  /// The tab search the pages report their reads to; without it the toolbar
  /// has no search.
  @override
  final TabSearch? tabSearch;

  /// Unloads tabs off screen; without it the menu has no Tab limits.
  final TabUnloading? tabUnloading;

  /// Desktop only. What "Show tab memory" and tab hover cards read; without it
  /// neither shows memory.
  @override
  final TabMemory? tabMemory;

  /// Desktop only. Pictures of tab pages for hover cards and the tab
  /// search; without it neither shows one.
  final TabPictures? tabPictures;

  /// Desktop only. Number keys for tabs; without it chips show no number.
  final TabKeys? tabKeys;

  /// Desktop only. Hides the top bar; without it the menu has no Hide top
  /// bar.
  @override
  final TopBarHiding? topBar;

  /// Android only. Hides the status bar; without it the menu has no Full
  /// screen.
  @override
  final FullScreen? fullScreen;
  @override
  final FrameRate? frameRate;

  /// Android only. The one bar below the page ([PhoneBar]), in the right
  /// thumb's reach, in place of the desktop's top bar ([DesktopBar]), and
  /// its hiding while the page scrolls down; null shows the desktop bar.
  final PhoneBarHiding? phoneBar;

  /// The presses of an app's Ask button.
  final Stream<void>? asks;
  @override
  State<RelayApp> createState() => _RelayAppState();
}

class _RelayAppState extends State<RelayApp> {
  late ThemeMode themeMode = widget.initialThemeMode;
  @override
  Widget build(BuildContext context) => MaterialApp(
    title: 'Relay Flutter — experiment',
    scaffoldMessengerKey: widget.messenger,
    debugShowCheckedModeBanner: false,
    theme: workspaceTheme(Brightness.light),
    darkTheme: workspaceTheme(Brightness.dark),
    themeMode: themeMode,
    builder: (context, child) => WindowCapture(
      child: Theme(
        data: MediaQuery.sizeOf(context).width < wideWorkspace
            ? Theme.of(context).copyWith(
                visualDensity: VisualDensity.standard,
                iconButtonTheme: IconButtonThemeData(
                  style: IconButton.styleFrom(
                    minimumSize: const Size(44, 44),
                    iconSize: 20,
                  ),
                ),
              )
            : Theme.of(context),
        child: child!,
      ),
    ),
    home: RelayShell(
      app: widget,
      themeMode: themeMode,
      onThemeMode: (mode) {
        setState(() => themeMode = mode);
        widget.saveThemeMode?.call(mode);
      },
    ),
  );
}

class RelayShell extends StatefulWidget {
  const RelayShell({
    super.key,
    required this.app,
    required this.themeMode,
    required this.onThemeMode,
  });

  /// The app, whose owners and settings the shell uses.
  final RelayApp app;
  final ThemeMode themeMode;
  final ValueChanged<ThemeMode> onThemeMode;
  @override
  State<RelayShell> createState() => _RelayShellState();
}

class _RelayShellState extends State<RelayShell> {
  ColorScheme get colors => Theme.of(context).colorScheme;
  Workspace get w => widget.app.workspace;
  late final search = ToolbarSearch(
    w,
    tabs: widget.app.tabSearch,
    experiment: widget.app.addressSwitching,
    previous: _previous,
    showPage: layout.showPage,
    onSwitch: (tab) => actions.showTab(tab),
    onOpenApp: _choose,
  );
  late final layout = ChatLayout(
    widget.app.initialChatOpen,
    widget.app.initialChatWidth,
    widget.app.saveChatOpen,
    widget.app.saveChatWidth,
  );
  late final capture = AreaCapture(context, w, layout);
  late final chat = ChatInput(
    w,
    layout,
    capture,
    widget.app.initialDraft,
    widget.app.saveDraft,
  );
  late final folds = StepFolds();
  late final conversations = ConversationList(w, _selectedConversation);
  late final actions = ShellActions(
    context,
    w,
    widget.app.updates,
    layout,
    chat.flush,
    _selectedConversation,
    tabUnloading: widget.app.tabUnloading,
  );

  int lastPresentation = 0;

  /// The page shown on the whole screen.
  BrowserSurface? onScreen;
  // The conversation last opened on another device opens here too.
  late final AppLifecycleListener _lifecycle;
  StreamSubscription<void>? _asks;
  late final PreviousTab _previous;

  /// Android only. The phone's reloads, with what they show; unused while
  /// the phone bar is off.
  late final reload = PhoneReload(w);

  @override
  void initState() {
    super.initState();
    _previous = PreviousTab(w);
    _lifecycle = AppLifecycleListener(
      onResume: () {
        unawaited(w.openCurrentConversation());
        unawaited(widget.app.updates?.check());
        unawaited(w.vpnSites?.refresh());
      },
    );
    // An app's Ask button: chat opens, ready to type.
    _asks = widget.app.asks?.listen((_) {
      layout.openChat();
      chat.write();
    });
    chat.addListener(_redraw);
    layout.addListener(_redraw);
    capture.addListener(_redraw);
    w.addListener(_changed);
    w.recorder.addListener(_changed);
    widget.app.updates?.addListener(_changed);
    widget.app.tabKeys?.addListener(_redraw);
    HardwareKeyboard.instance.addHandler(_tabKey);
    if (widget.app.tabKeys case final TabKeys keys when Platform.isWindows) {
      _pageNumbers = windowsPageNumbers.listen((event) {
        if (event.$2 == -1) w.recorder.pageNumber(event.$1);
        if (_tabKeysAvailable) {
          keys.handlePageNumber(event.$1, event.$2, actions.showTab);
        }
      });
    }
    widget.app.addressSwitching?.addListener(_redraw);
    widget.app.topBar?.addListener(_redraw);
    widget.app.phoneBar?.addListener(_redraw);
    widget.app.fullScreen?.addListener(_redraw);
    reload.addListener(_redraw);
    // Hidden bars come out while the toolbar's search is open.
    search.addListener(_holdBars);
  }

  StreamSubscription<(int, int)>? _pageNumbers;

  bool get _tabKeysAvailable {
    if (ModalRoute.isCurrentOf(context) != false) return true;
    widget.app.tabKeys?.cancelPress();
    return false;
  }

  void _holdBars() {
    widget.app.topBar?.hold(search, search.isOpen);
    widget.app.phoneBar?.hold(search, search.isOpen);
  }

  // A dialog over the workspace keeps the keyboard.
  bool _tabKey(KeyEvent event) {
    if (!_tabKeysAvailable) return false;
    // Opens a new tab, as the New tab button does. Held down, it opens one.
    if (RelayKey.newTab.accepts(event, repeats: false)) {
      actions.newTab();
      return true;
    }
    if (_previous.handle(event, actions.showTab)) return true;
    return widget.app.tabKeys?.handle(event, actions.showTab) == true;
  }

  void _changed() {
    if (mounted) {
      capture.follow(w.active);
      setState(() {
        if (lastPresentation != w.presentations) {
          layout.showPage(
            closeChat: MediaQuery.sizeOf(context).width < wideWorkspace,
          );
        }
        lastPresentation = w.presentations;
      });
    }
  }

  void _redraw() => setState(() {});

  @override
  void dispose() {
    widget.app.addressSwitching?.removeListener(_redraw);
    widget.app.topBar?.removeListener(_redraw);
    widget.app.phoneBar?.removeListener(_redraw);
    widget.app.fullScreen?.removeListener(_redraw);
    reload.dispose();
    _lifecycle.dispose();
    unawaited(_asks?.cancel());
    widget.app.tabMemory?.dispose();
    chat.dispose();
    folds.dispose();
    conversations.dispose();
    search.dispose();
    layout.dispose();
    capture.dispose();
    w.removeListener(_changed);
    w.recorder.removeListener(_changed);
    widget.app.updates?.removeListener(_changed);
    widget.app.updates?.dispose();
    widget.app.tabSearch?.dispose();
    widget.app.tabUnloading?.dispose();
    widget.app.addressSwitching?.dispose();
    widget.app.tabPictures?.dispose();
    _pageNumbers?.cancel();
    HardwareKeyboard.instance.removeHandler(_tabKey);
    widget.app.tabKeys?.dispose();
    _previous.dispose();
    widget.app.topBar?.dispose();
    widget.app.phoneBar?.dispose();
    w.dispose();
    widget.app.onClose?.call();
    super.dispose();
  }

  Future<void> _choose(WorkspaceApp app) async {
    layout.showPage();
    try {
      final chosen = w.chooseApp(
        app,
        (id) => showDialog<void>(
          context: context,
          builder: (_) => AppLibrary(workspace: w, appId: id),
        ),
      );
      // The new Browser tab is selected by now; once it is built, the
      // keyboard goes to the toolbar's search, as a browser's new tab gives
      // it to its address bar.
      if (app.isBrowser) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) search.open();
        });
      }
      await chosen;
      if (mounted && MediaQuery.sizeOf(context).width < wideWorkspace) {
        layout.closeChat();
      }
    } catch (_) {}
  }

  void _selectedConversation() {
    actions.conversationChosen();
    chat.clear();
    setState(() {
      layout.openChat();
      capture.remove();
    });
  }

  Future<void> _newConversation() async {
    try {
      await w.newConversation();
      if (mounted) _selectedConversation();
    } catch (e) {
      w.error = e.toString();
      w.changed();
    }
  }

  @override
  Widget build(BuildContext context) {
    widget.app.tabSearch?.follow(List.of(w.tabs), w.allowedApps);
    // Several controls open or close chat; the panel reopens as it was left.
    layout.saveOpenIfChanged();
    // A fullscreen page takes the whole screen when its tab shows alone; in
    // split view it fills only its own pane. Leaving the screen for any other
    // reason, such as another tab opening, also ends the page's fullscreen.
    w.splitShown = MediaQuery.sizeOf(context).width >= wideWorkspace;
    final inSplit = w.splitShown && w.shownSplit != null;
    final active = w.active?.page?.browser;
    final full = active?.fullScreen == true && !inSplit ? active : null;
    if (full != onScreen) {
      unawaited(onScreen?.fillScreen(false));
      unawaited(full?.fillScreen(true));
      onScreen = full;
    }
    final screen = full != null;
    w.pageShown = !layout.only || screen;
    // Chat alone shows no page to scroll, so the bar comes out.
    widget.app.phoneBar?.follow(w.focusedPage?.page);
    return BackSwipe(
      w,
      layout,
      search,
      conversations,
      child: Scaffold(
        // On a phone the keyboard slides over the page (see KeyboardOverPage).
        resizeToAvoidBottomInset: widget.app.phoneBar == null,
        // Full screen gives the page the status bar's place, under the
        // camera's cutout too.
        body: KeyboardOverPage(
          child: SafeArea(
            top: widget.app.fullScreen?.on != true,
            maintainBottomViewPadding: true,
            child: Stack(
              fit: StackFit.expand,
              children: [
                TweenAnimationBuilder(
                  tween: Tween<double>(
                    end:
                        (widget.app.topBar?.shown ??
                                widget.app.phoneBar?.shown) ==
                            false
                        ? 0
                        : 1,
                  ),
                  duration: MediaQuery.disableAnimationsOf(context)
                      ? Duration.zero
                      : const Duration(milliseconds: 200),
                  curve: Curves.easeInOut,
                  builder: (context, barShown, _) => _shell(screen, barShown),
                ),
                if (widget.app.tabKeys case final keys?
                    when !screen && ModalRoute.isCurrentOf(context) != false)
                  Positioned(
                    top: DesktopBar.height + 12,
                    left: 16,
                    right: 16,
                    child: Center(child: TabKeyNotice(keys)),
                  ),
                if (widget.app.frameRate case final rate?)
                  Positioned(top: 4, right: 4, child: FrameRateLabel(rate)),
              ],
            ),
          ),
        ),
      ),
    );
  }

  /// The window's regions, with the desktop's top bar or the phone's bar
  /// [barShown] out (see [TopBarHiding] and [PhoneBarHiding]).
  Widget _shell(bool screen, double barShown) => Column(
    children: [
      if (!screen && widget.app.phoneBar == null)
        switch (widget.app.topBar) {
          final topBar? => TopBar(
            topBar,
            shown: barShown,
            height: DesktopBar.height,
            child: _desktopBar(),
          ),
          null => _desktopBar(),
        },
      if ((w.error ?? w.pollError) != null && !screen)
        MaterialBanner(
          content: Text(w.error ?? w.pollError!, maxLines: 3),
          actions: [
            TextButton(
              onPressed: () {
                w.error = null;
                w.pollError = null;
                w.changed();
              },
              child: const Text('Dismiss'),
            ),
          ],
        ),
      Expanded(
        child: LayoutBuilder(
          builder: (context, size) {
            final desktop = size.maxWidth >= wideWorkspace;
            chat.follow(w.active, desktop: desktop);
            final page = PageStack(
              w,
              desktop,
              capture,
              layout,
              _choose,
              () => actions.run(WorkspaceAction.servers),
              _redraw,
              search: widget.app.tabSearch,
              pictures: widget.app.tabPictures,
              reload: widget.app.phoneBar == null ? null : reload,
              slideOnSwitch: widget.app.phoneBar != null,
            );
            return ChatDock(
              layout,
              w,
              size,
              screen,
              page,
              ChatPanel(
                w,
                chat,
                layout,
                capture,
                actions,
                _selectedConversation,
                _newConversation,
                folds: folds,
                conversations: conversations,
                downloads: widget.app.downloads,
              ),
            );
          },
        ),
      ),
      if (!screen && widget.app.phoneBar != null)
        // The bar slides down out of view, and up with the keyboard.
        KeyboardLift(
          child: ClipRect(
            child: Align(
              alignment: Alignment.topCenter,
              heightFactor: barShown,
              child: PhoneBar(
                w,
                layout,
                search,
                actions,
                menu: _menu,
                previous: _previous,
                reload: reload,
              ),
            ),
          ),
        ),
    ],
  );

  /// The tab strip, beside the shown tab's pill.
  Widget _tabStrip() {
    final tabMemory = widget.app.tabMemory;
    Widget strip(MemoryReading? memory) {
      // Narrow windows show only the selected tab, never the split.
      final split = MediaQuery.sizeOf(context).width >= wideWorkspace
          ? w.shownSplit
          : null;
      return WorkspaceTabs(
        tabs: List.of(w.tabs),
        selected: layout.only ? null : split ?? w.active,
        split: split?.layout.tabs,
        draggable: MediaQuery.sizeOf(context).width >= wideWorkspace,
        onMove: w.moveTab,
        onLeaveSplit: w.leaveSplit,
        memory: memory,
        number: widget.app.tabKeys?.numberOf,
        locked: widget.app.tabKeys?.locked,
        hoverCard: switch (widget.app.tabPictures) {
          final pictures? => (tab, shown) => TabPreview(
            tab: tab,
            shown: shown,
            pictures: pictures,
            read: tabMemory?.read,
          ),
          null => null,
        },
        onSelect: actions.showTab,
        onClose: w.closeTab,
      );
    }

    return tabMemory == null
        ? strip(null)
        : ValueListenableBuilder(
            valueListenable: tabMemory,
            builder: (context, memory, _) => strip(memory),
          );
  }

  /// The workspace menu's entries, for whichever bar shows.
  WorkspaceMenuItems get _menu => WorkspaceMenuItems(
    actions,
    w,
    widget.app,
    widget.themeMode,
    widget.onThemeMode,
  );

  Widget _desktopBar() => DesktopBar(
    w,
    layout,
    search,
    actions,
    menu: _menu,
    tabs: _tabStrip(),
    pictures: widget.app.tabPictures,
  );
}
