import 'dart:async';
import 'dart:convert';
import 'dart:io' show Directory, Platform;

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uuid/uuid.dart';

import 'address_bar.dart';
import 'android_full_screen.dart';
import 'area_capture.dart';
import 'back_swipe.dart';
import 'chat_dock.dart';
import 'chat_panel.dart';
import 'page_press.dart';
import 'page_stack.dart';
import 'browser_connection.dart';
import 'browser_ad_block.dart';
import 'browser_downloads.dart';
import 'relay_api.dart';
import 'web_page.dart';
import 'windows_web_view.dart';
import 'workspace.dart';
import 'workspace_menu.dart';
import 'app_library.dart';
import 'app_updates.dart';
import 'workspace_style.dart';
import 'workspace_tabs.dart';
import 'page_surface.dart';
import 'tab_icons.dart';
import 'tab_keys.dart';
import 'tab_memory.dart';
import 'tab_picks.dart';
import 'tab_pictures.dart';
import 'tab_preview.dart';
import 'tab_search.dart';
import 'tab_search_box.dart';
import 'tab_unloading.dart';
import 'top_bar_hiding.dart';
import 'window_capture.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  if (Platform.isWindows) {
    final support = await getApplicationSupportDirectory();
    await registerWindowsWebView('${support.path}\\WebView2');
  }
  if (Platform.isMacOS) listenForPagePresses();
  final prefs = await SharedPreferences.getInstance();
  final device = prefs.getString('device') ?? const Uuid().v4();
  await prefs.setString('device', device);
  // Open tabs. The key keeps its first name, from when only an update restart
  // saved them, so tabs survive updating from or returning to an older build.
  final session = prefs.getString('updateSession');
  // One upload at a time, so the server keeps the latest tabs; a failure only
  // leaves its copy older.
  var tabsUpload = Future<void>.value();
  final api = RelayApi(
    Uri.parse(
      const String.fromEnvironment(
        'RELAY_URL',
        defaultValue: 'http://127.0.0.1:3250',
      ),
    ),
  );
  // Desktop only: highlights, the page trace, downloads and ad blocking.
  final desktop = Platform.isMacOS || Platform.isWindows;
  final messenger = GlobalKey<ScaffoldMessengerState>();
  final downloads = desktop ? BrowserDownloads(messenger) : null;
  final adBlock = desktop ? (BrowserAdBlock(api, prefs)..start()) : null;
  // Shown to the user's other devices beside the tabs this one saves.
  final deviceName = Platform.isMacOS
      ? 'Mac'
      : Platform.isWindows
      ? 'Windows PC'
      : Platform.operatingSystem;
  final tabSearch = TabSearch(api, picks: TabPicks(prefs));
  late final Workspace workspace;
  late final TabIcons tabIcons;
  workspace = Workspace(
    api: api,
    deviceId: device,
    pages: (spec, changed) => createWebPage(
      spec,
      changed,
      history: api,
      records: desktop ? api : null,
      downloads: downloads,
      adBlock: adBlock,
      onRead: tabSearch.pageRead,
      openInNewTab: workspace.openInNewTab,
    ),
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
  );
  final support = (await getApplicationSupportDirectory()).path;
  tabIcons = await TabIcons.open(workspace, Directory('$support/tab-icons'));
  final tabPictures = desktop
      ? await TabPictures.open(workspace, Directory('$support/tab-pictures'))
      : null;
  final tabUnloading = TabUnloading(
    workspace,
    prefs,
    readMemory: Platform.isMacOS ? readMemory : null,
    beforeUnload: tabPictures?.keep,
  );
  final tabKeys = Platform.isMacOS || Platform.isWindows
      ? TabKeys(workspace, prefs)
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
  );
  unawaited(connection.connect());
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
      onClose: connection.close,
      browserHistory: true,
      messenger: messenger,
      tabSearch: tabSearch,
      tabUnloading: tabUnloading,
      tabPictures: tabPictures,
      tabKeys: tabKeys,
      topBar: topBar,
      fullScreen: fullScreen,
      barsAtBottom: Platform.isAndroid,
    ),
  );
  unawaited(workspace.start());
}

class RelayApp extends StatefulWidget {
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
    this.browserHistory = false,
    this.messenger,
    this.tabSearch,
    this.tabUnloading,
    this.tabPictures,
    this.tabKeys,
    this.topBar,
    this.fullScreen,
    this.barsAtBottom = false,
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
  final AppUpdates? updates;

  /// Browser tabs keep the server's browsing history, and the address bar
  /// suggests pages from it.
  final bool browserHistory;

  /// Shows notices from outside the widget tree, such as downloads'.
  final GlobalKey<ScaffoldMessengerState>? messenger;

  /// The tab search the pages report their reads to; without it the toolbar
  /// has no search.
  final TabSearch? tabSearch;

  /// Unloads tabs off screen; without it the menu has no Tab limits.
  final TabUnloading? tabUnloading;

  /// Desktop only. Pictures of tab pages for hover cards and the tab
  /// search; without it neither shows one.
  final TabPictures? tabPictures;

  /// Desktop only. Number keys for tabs; without it chips show no number.
  final TabKeys? tabKeys;

  /// Desktop only. Hides the toolbar and address bars; without it the menu
  /// has no Hide top bar.
  final TopBarHiding? topBar;

  /// Android only. Hides the status bar; without it the menu has no Full
  /// screen.
  final FullScreen? fullScreen;

  /// The toolbar and Browser tabs' bars sit below the page, in a phone
  /// user's thumb reach, as in Chrome's bottom address bar (Android).
  final bool barsAtBottom;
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
      workspace: widget.workspace,
      initialDraft: widget.initialDraft,
      initialChatWidth: widget.initialChatWidth,
      saveChatWidth: widget.saveChatWidth,
      initialChatOpen: widget.initialChatOpen,
      saveChatOpen: widget.saveChatOpen,
      saveDraft: widget.saveDraft,
      themeMode: themeMode,
      onThemeMode: (mode) {
        setState(() => themeMode = mode);
        widget.saveThemeMode?.call(mode);
      },
      onClose: widget.onClose,
      updates: widget.updates,
      browserHistory: widget.browserHistory,
      tabSearch: widget.tabSearch,
      tabUnloading: widget.tabUnloading,
      tabPictures: widget.tabPictures,
      tabKeys: widget.tabKeys,
      topBar: widget.topBar,
      fullScreen: widget.fullScreen,
      barsAtBottom: widget.barsAtBottom,
    ),
  );
}

class RelayShell extends StatefulWidget {
  const RelayShell({
    super.key,
    required this.workspace,
    required this.initialDraft,
    this.initialChatWidth = .30,
    this.saveChatWidth,
    this.initialChatOpen = true,
    this.saveChatOpen,
    required this.saveDraft,
    required this.themeMode,
    required this.onThemeMode,
    this.onClose,
    this.updates,
    this.browserHistory = false,
    this.tabSearch,
    this.tabUnloading,
    this.tabPictures,
    this.tabKeys,
    this.topBar,
    this.fullScreen,
    this.barsAtBottom = false,
  });
  final Workspace workspace;
  final String initialDraft;
  final double initialChatWidth;
  final Future<void> Function(double)? saveChatWidth;
  final bool initialChatOpen;
  final Future<void> Function(bool)? saveChatOpen;
  final Future<void> Function(String) saveDraft;
  final ThemeMode themeMode;
  final ValueChanged<ThemeMode> onThemeMode;
  final VoidCallback? onClose;
  final AppUpdates? updates;
  final bool browserHistory;
  final TabSearch? tabSearch;
  final TabUnloading? tabUnloading;
  final TabPictures? tabPictures;
  final TabKeys? tabKeys;
  final TopBarHiding? topBar;
  final FullScreen? fullScreen;
  final bool barsAtBottom;
  @override
  State<RelayShell> createState() => _RelayShellState();
}

class _RelayShellState extends State<RelayShell> {
  ColorScheme get colors => Theme.of(context).colorScheme;
  Workspace get w => widget.workspace;
  late final address = AddressInput(
    w,
    history: widget.browserHistory,
    tabs: widget.tabSearch,
    onSwitch: _selectTab,
  );
  late final layout = ChatLayout(
    widget.initialChatOpen,
    widget.initialChatWidth,
    widget.saveChatOpen,
    widget.saveChatWidth,
  );
  late final capture = AreaCapture(context, w, layout);
  late final chat = ChatInput(
    w,
    layout,
    capture,
    widget.initialDraft,
    widget.saveDraft,
  );
  late final actions = ShellActions(
    context,
    w,
    widget.updates,
    layout,
    chat.flush,
    _selectedConversation,
    tabUnloading: widget.tabUnloading,
  );

  int lastPresentation = 0;

  /// The page shown on the whole screen.
  BrowserSurface? onScreen;
  // The conversation last opened on another device opens here too.
  late final AppLifecycleListener _lifecycle;

  /// Desktop only (macOS).
  late final tabMemory = TabMemory(readMemory, _loadedPages);
  List<PageSurface> _loadedPages() => [for (final tab in w.tabs) ?tab.page];

  @override
  void initState() {
    super.initState();
    _lifecycle = AppLifecycleListener(
      onResume: () {
        unawaited(w.openCurrentConversation());
        unawaited(widget.updates?.check());
      },
    );
    chat.addListener(_redraw);
    layout.addListener(_redraw);
    capture.addListener(_redraw);
    w.addListener(_changed);
    w.recorder.addListener(_changed);
    widget.updates?.addListener(_changed);
    widget.tabKeys?.addListener(_redraw);
    HardwareKeyboard.instance.addHandler(_tabKey);
    widget.topBar?.addListener(_redraw);
    widget.fullScreen?.addListener(_redraw);
    // Hidden bars come out while an address is typed or the toolbar's tab
    // search is open.
    address.focus.addListener(_holdTopBar);
    widget.tabSearch?.addListener(_holdTopBar);
  }

  void _holdTopBar() {
    widget.topBar?.hold(address, address.focus.hasFocus);
    widget.topBar?.hold(TabSearch, widget.tabSearch?.place is InToolbar);
  }

  // A dialog over the workspace keeps the keyboard.
  bool _tabKey(KeyEvent event) {
    if (ModalRoute.isCurrentOf(context) == false) return false;
    if (_newTabKey.accepts(event, HardwareKeyboard.instance)) {
      _newTab();
      return true;
    }
    return widget.tabKeys?.handle(event, _selectTab) == true;
  }

  // Ctrl+T, or Cmd+T on the Mac, opens a new tab, as the New tab button
  // does. Held down, it opens one.
  static SingleActivator get _newTabKey {
    final mac = defaultTargetPlatform == TargetPlatform.macOS;
    return SingleActivator(
      LogicalKeyboardKey.keyT,
      control: !mac,
      meta: mac,
      includeRepeats: false,
    );
  }

  void _newTab() {
    layout.showPage();
    w.newTab();
    if (MediaQuery.sizeOf(context).width < wideWorkspace) {
      layout.closeChat();
    }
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
    widget.topBar?.removeListener(_redraw);
    widget.fullScreen?.removeListener(_redraw);
    _lifecycle.dispose();
    tabMemory.dispose();
    chat.dispose();
    address.dispose();
    layout.dispose();
    capture.dispose();
    w.removeListener(_changed);
    w.recorder.removeListener(_changed);
    widget.updates?.removeListener(_changed);
    widget.updates?.dispose();
    widget.tabSearch?.dispose();
    widget.tabUnloading?.dispose();
    widget.tabPictures?.dispose();
    HardwareKeyboard.instance.removeHandler(_tabKey);
    widget.tabKeys?.dispose();
    widget.topBar?.dispose();
    w.dispose();
    widget.onClose?.call();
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
      // The new Browser tab is selected by now; once its bar is built, the
      // keyboard goes to its address field, as a browser's new tab does.
      if (app.isBrowser) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) address.focus.requestFocus();
        });
      }
      await chosen;
      if (mounted && MediaQuery.sizeOf(context).width < wideWorkspace) {
        layout.closeChat();
      }
    } catch (_) {}
  }

  void _selectedConversation() {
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
    address.follow(w.active);
    widget.tabSearch?.follow(List.of(w.tabs));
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
    return BackSwipe(
      w,
      layout,
      child: Scaffold(
        // Full screen gives the page the status bar's place, under the
        // camera's cutout too.
        body: SafeArea(
          top: widget.fullScreen?.on != true,
          child: TweenAnimationBuilder(
            tween: Tween<double>(end: widget.topBar?.shown == false ? 0 : 1),
            duration: MediaQuery.disableAnimationsOf(context)
                ? Duration.zero
                : const Duration(milliseconds: 200),
            curve: Curves.easeInOut,
            builder: (context, barShown, _) => _shell(screen, barShown),
          ),
        ),
      ),
    );
  }

  /// The window's regions, with the top bars [barShown] out (see
  /// [TopBarHiding]).
  Widget _shell(bool screen, double barShown) => Column(
    children: [
      if (!screen && !widget.barsAtBottom)
        switch (widget.topBar) {
          final topBar? => TopBar(
            topBar,
            shown: barShown,
            height: _toolbarHeight,
            child: _toolbar(),
          ),
          null => _toolbar(),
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
              address,
              capture,
              layout,
              _choose,
              () => actions.run(WorkspaceAction.servers),
              _redraw,
              search: widget.tabSearch,
              pictures: widget.tabPictures,
              barShown: barShown,
              onBarPointer: widget.topBar?.pointer,
              barsAtBottom: widget.barsAtBottom,
            );
            return ChatDock(
              layout,
              w,
              size,
              screen,
              page,
              barBelow: widget.barsAtBottom && w.active?.isBrowser == true
                  ? BrowserBar.height
                  : 0,
              ChatPanel(
                w,
                chat,
                layout,
                capture,
                actions,
                _selectedConversation,
                _newConversation,
              ),
            );
          },
        ),
      ),
      if (!screen && widget.barsAtBottom) _toolbar(),
    ],
  );

  /// Shows [tab] alone, as a click on its chip or a tab search result does.
  void _selectTab(WorkspaceTab tab) {
    w.recorder.action('select tab', {'tab': tab.title});
    layout.showPage();
    w.select(tab, alone: true, opened: true);
  }

  Widget _mark() => Row(
    mainAxisSize: MainAxisSize.min,
    children: [
      const RelayMark(size: 24),
      if (MediaQuery.sizeOf(context).width >= 600) ...[
        const SizedBox(width: 9),
        const Text(
          'Relay',
          style: TextStyle(fontWeight: FontWeight.w600, fontSize: 14),
        ),
      ],
    ],
  );

  /// The tab strip, beside the mark or the toolbar's tab search.
  Widget _tabStrip() => ValueListenableBuilder(
    valueListenable: tabMemory,
    builder: (context, memory, _) {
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
        number: widget.tabKeys?.numberOf,
        hoverCard: switch (widget.tabPictures) {
          final pictures? => (tab, shown) => TabPreview(
            tab: tab,
            shown: shown,
            pictures: pictures,
            read: Platform.isMacOS ? () => readMemory(_loadedPages()) : null,
          ),
          null => null,
        },
        onSelect: _selectTab,
        onClose: w.closeTab,
      );
    },
  );

  static const _toolbarHeight = 48.0;

  Widget _toolbar() => Container(
    height: _toolbarHeight,
    // The mark's button adds 4 on its left, so the mark stays 10 in.
    padding: EdgeInsets.only(
      left: widget.tabSearch == null ? 10 : 6,
      right: 10,
    ),
    decoration: BoxDecoration(
      color: colors.surfaceContainerHighest,
      border: widget.barsAtBottom
          ? Border(top: BorderSide(color: colors.outline))
          : Border(bottom: BorderSide(color: colors.outline)),
    ),
    child: Row(
      children: [
        Expanded(
          child: switch (widget.tabSearch) {
            final search? => TabSearchField(
              search,
              onSelect: _selectTab,
              pictures: widget.tabPictures,
              tabs: _tabStrip(),
              child: _mark(),
            ),
            null => Row(
              children: [
                _mark(),
                const SizedBox(width: 18),
                Expanded(child: _tabStrip()),
              ],
            ),
          },
        ),
        IconButton(
          tooltip: 'New tab',
          onPressed: _newTab,
          icon: const Icon(Icons.add),
        ),
        const SizedBox(width: 8),
        IconButton(
          tooltip: w.recorder.recording
              ? 'Recording. Stop and save'
              : 'Record a bug or request',
          onPressed: () => actions.run(WorkspaceAction.record),
          icon: w.recorder.recording
              ? const Icon(Icons.fiber_manual_record, color: Colors.red)
              : Icon(
                  Icons.fiber_manual_record_outlined,
                  color: colors.onSurfaceVariant,
                ),
        ),
        IconButton(
          tooltip: 'Toggle chat',
          onPressed: () {
            w.recorder.action(layout.open ? 'close chat' : 'open chat');
            layout.toggle();
          },
          icon: Icon(
            Icons.view_sidebar_outlined,
            color: layout.open ? colors.primary : colors.onSurfaceVariant,
          ),
        ),
        WorkspaceMenu(
          actions,
          w,
          widget.updates,
          widget.themeMode,
          widget.onThemeMode,
          tabMemory,
          tabSearch: widget.tabSearch,
          topBar: widget.topBar,
          fullScreen: widget.fullScreen,
        ),
      ],
    ),
  );
}
