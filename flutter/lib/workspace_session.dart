part of 'workspace.dart';

/// Saving this device's open tabs, restoring them when Relay starts, and
/// opening a copy of the tabs another device saved.
extension WorkspaceSession on Workspace {
  Json session() => {
    'active': switch (shownSplit ?? active) {
      final tab? => tabs.indexOf(tab),
      null => -1,
    },
    'tabs': [
      for (final tab in tabs)
        if (tab is SplitTab)
          tab.toJson(tabs.indexOf)
        else if (Workspace._kept(tab) case final kept)
          {
            'id': tab.id,
            'appId': tab.appId,
            'title': kept.title,
            if (tab.vpn) 'vpn': true,
            if (tab.route == BrowserRoute.local) 'local': true,
            'url': kept.url,
            'source': kept.source,
            'context': kept.view,
          },
    ],
  };

  /// The ids of this device's tabs: the open ones and the saved ones still to
  /// restore, whose files kept on this device stay. A restore may stay
  /// incomplete for a whole run.
  Set<String> get sessionTabIds => {
    for (final tab in tabs) tab.id,
    for (final saved in pendingSession?['tabs'] as List? ?? const [])
      if (saved is Map && saved['id'] is String) saved['id'] as String,
  };

  /// Whether the start's first restore of the saved tabs has ended, complete
  /// or not. A later retry places only the tabs it could not, so a tab closed
  /// meanwhile stays closed.
  bool get restoreTried => _sessionLoaded;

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
    final complete = _placeTabs(saved, restored, keepIds: placed == null);
    final selected = restored[saved['active']] ?? tabs.lastOrNull;
    if (active == null && selected != null && tabs.contains(selected)) {
      select(selected);
    }
    changed();
    await Future.wait([for (final tab in shownTabs) ?tab.reloading]);
    return complete;
  }

  /// Desktop only. The destinations needed to reopen one numbered tab.
  /// Pane ids let a split reuse the tabs that stayed open when it closed.
  Json shortcutDestination(WorkspaceTab tab) {
    final group = [if (tab is SplitTab) ...tab.layout.tabs, tab];
    return {
      'tabs': [
        for (final member in group)
          if (member is SplitTab)
            member.toJson(group.indexOf)
          else
            _shortcutPage(member),
      ],
    };
  }

  Json _shortcutPage(WorkspaceTab member) => {
    'id': member.id,
    'appId': member.appId,
    if (member.isBrowser) 'url': member.address,
    if (member.vpn) 'vpn': true,
    if (member.route == BrowserRoute.local) 'local': true,
    'source': ?(member.unloaded?.source ?? member.report?['source']),
  };

  /// A closed split keeps its layout while its still-open panes can move to
  /// another address or route before they too close.
  void rememberShortcutPanes(Json destination) {
    final items = (destination['tabs'] as List).cast<Json>();
    for (var i = 0; i < items.length - 1; i++) {
      final pane = tabs.where((tab) => tab.id == items[i]['id']).firstOrNull;
      if (pane != null) items[i] = _shortcutPage(pane);
    }
  }

  /// Desktop only. Places the saved tab and its missing panes synchronously.
  /// Selecting the returned tab starts the normal reload on its saved route.
  WorkspaceTab? reopenShortcut(Json destination) {
    final items = (destination['tabs'] as List).cast<Json>();
    final placed = <int, WorkspaceTab>{};
    for (final (index, item) in items.indexed) {
      final open = tabs.where((tab) => tab.id == item['id']).firstOrNull;
      if (open != null) {
        placed[index] = open;
      } else if (item['appId'] case final String appId
          when !apps.any((app) => app.id == appId)) {
        error = 'Could not reopen tab: App $appId is unavailable.';
        changed();
        return null;
      }
    }
    _placeTabs(destination, placed, keepIds: true);
    return placed[items.length - 1];
  }

  bool _placeTabs(
    Json saved,
    Map<int, WorkspaceTab> restored, {
    required bool keepIds,
  }) {
    final items = (saved['tabs'] as List).cast<Json>();
    var complete = true;
    final splits = <(int, SplitTab, Json)>[];
    for (var index = 0; index < items.length; index++) {
      // A reconnect retries only unfinished tabs, preserving later user changes.
      if (restored.containsKey(index)) continue;
      final item = items[index], id = keepIds ? item['id'] : null;
      // A shortcut may already have reopened this device’s tab while its
      // startup session was waiting for an app to become available.
      if (id != null) {
        final open = tabs.where((tab) => tab.id == id).firstOrNull;
        if (open != null) {
          restored[index] = open;
          continue;
        }
      }
      if (item['split'] != null) {
        // Its panes are found once every tab is added.
        final split = SplitTab(id: id);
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
              route: BrowserRoute.of(
                Uri.tryParse(url ?? '') ?? Uri(),
                vpn: item['vpn'] == true,
                local: item['local'] == true,
              ),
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
              icon: id is String ? keptIcon?.call(id) : null,
              source: source,
              view: item['context'] as Json?,
            );
      tabs.add(restored[index] = _showAppIcon(tab));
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
    // Opening counts as use, so the tab limits do not take the copies first.
    for (final tab in placed.values) {
      tab.used = ++_uses;
    }
    final shown = placed[saved['active']];
    if (shown != null && tabs.contains(shown)) select(shown);
    if (blank != null && tabs.contains(blank) && !placed.containsValue(blank)) {
      closeTab(blank);
    }
    await restoring;
  }
}
