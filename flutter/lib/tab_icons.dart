import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'tab_files.dart';
import 'workspace.dart';

/// Keeps each tab's site or app icon as a PNG ([TabFiles]), so a tab restored
/// at start shows its icon before its page loads ([kept]). A loaded tab's file
/// follows its icon: written when the icon changes, deleted when the tab shows
/// none. Unlike tab pictures, a VPN tab's icon and a login page's are kept: an
/// icon is the site's logo, not the page's content.
/// Listens for the workspace's whole life, so it needs no dispose.
class TabIcons {
  TabIcons._(this._w, this._files, this._icons) {
    _w.addListener(_changed);
  }

  static Future<TabIcons> open(Workspace w, Directory folder) async {
    final files = await TabFiles.open(w, () => w.sessionTabIds, folder, 'png');
    return TabIcons._(w, files, {
      for (final id in [...files.ids]) id: ?await files.read(id),
    });
  }

  final Workspace _w;
  final TabFiles _files;
  // Each tab's icon as its file holds it.
  final Map<String, Uint8List> _icons;
  Directory get folder => _files.folder;

  /// The icon kept for the tab with [id].
  Uint8List? kept(String id) => _icons[id];

  void _changed() {
    for (final tab in _w.tabs) {
      if (tab.loadedPage == null) continue;
      final icon = tab.icon;
      if (identical(icon, _icons[tab.id])) continue;
      if (icon == null) {
        _icons.remove(tab.id);
      } else {
        _icons[tab.id] = icon;
      }
      _files.keep(tab.id, icon);
    }
    _icons.removeWhere((id, _) => !_files.has(id));
  }
}
