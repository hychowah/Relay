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
}
