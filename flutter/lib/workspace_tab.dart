part of 'workspace.dart';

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
  /// yet shown, or a tab unloaded to free its memory.
  UnloadedPage? unloaded;

  /// The reload of an unloaded tab under way.
  Future<void>? reloading;

  /// The tab's page did not load again: it keeps what reloading needs, and
  /// showing the tab or reloading it tries again.
  bool get reloadFailed => unloaded != null && error != null;

  // Whether the tab's page is still loading, so it may not unload yet.
  bool _loading = false;

  /// When the tab was last used: shown (alone or as a pane of the shown
  /// split) or read by the agent. Only compares with other tabs' stamps.
  int used = 0;
  String get title => unloaded?.title ?? page?.title ?? name;

  /// The app's own icon ([Workspace.appIcons]); until it is [_appIconKnown],
  /// an unloaded app tab shows the icon kept from before.
  Uint8List? appIcon;
  bool _appIconKnown = false;
  Uint8List? get icon => isBrowser
      ? unloaded?.icon ?? page?.browser?.icon
      : appIcon ?? (_appIconKnown ? null : unloaded?.icon);

  /// Where the tab is: the address an unloaded tab keeps, else its page's.
  String? get address => _switchingAddress ?? unloaded?.url ?? page?.url;
  // The replacement page may still show its start page during a route switch.
  String? _switchingAddress;

  /// The tab's own page, once loaded. While an unloaded tab loads again, or
  /// after a failed network switch left it a start page, the page it holds is
  /// not yet the tab's: there is none to picture, read or record a visit on.
  PageSurface? get loadedPage => unloaded == null ? page : null;

  void _replaceApp([Json? nextReport]) {
    dropPage();
    unloaded = null;
    report = nextReport;
    error = null;
  }

  Future<void> _attachPage(PageSurface next, VoidCallback changed) async {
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
    } finally {
      if (page == next) _loading = false;
    }
  }

  /// Closes the tab's page, if it has one, and leaves the tab without it.
  void dropPage() {
    page?.dispose();
    page = null;
    _loading = false;
  }
}
