import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'workspace.dart';

/// Keeps each tab's site or app icon as a PNG in [folder], so a tab restored
/// at start shows its icon before its page loads ([kept]). A loaded tab's file
/// follows its icon: written when the icon changes, deleted when the tab shows
/// none.
/// A file goes when its tab leaves the session (see
/// [WorkspaceSession.sessionTabIds]). Icons stay in [folder]: never in the
/// saved session, never sent. Unlike tab pictures, a VPN tab's icon and a
/// login page's are kept: an icon is the site's logo, not the page's content.
/// Listens for the workspace's whole life, so it needs no dispose.
class TabIcons {
  TabIcons._(this._w, this.folder, this._icons) {
    _w.addListener(_changed);
  }

  static Future<TabIcons> open(Workspace w, Directory folder) async {
    final icons = <String, Uint8List>{};
    try {
      await folder.create(recursive: true);
      await for (final file in folder.list()) {
        final name = file.uri.pathSegments.last;
        if (file is File && name.endsWith('.png')) {
          icons[name.substring(0, name.length - 4)] = await file.readAsBytes();
        }
      }
    } catch (_) {
      // An unreadable folder: restored tabs show the globe until they load.
    }
    return TabIcons._(w, folder, icons);
  }

  final Workspace _w;
  final Directory folder;
  // Each tab's icon as its file holds it once [_writing] is done.
  final Map<String, Uint8List> _icons;
  // The file changes, one at a time in order, so the latest one stays.
  Future<void> _writing = Future.value();

  /// The icon kept for the tab with [id].
  Uint8List? kept(String id) => _icons[id];

  void _changed() {
    for (final tab in _w.tabs) {
      if (tab.loadedPage == null) continue;
      final icon = tab.icon;
      if (!identical(icon, _icons[tab.id])) _keep(tab.id, icon);
    }
    final session = _w.sessionTabIds;
    for (final id in [..._icons.keys]) {
      if (!session.contains(id)) _keep(id, null);
    }
  }

  void _keep(String id, Uint8List? icon) {
    if (icon == null) {
      _icons.remove(id);
    } else {
      _icons[id] = icon;
    }
    final file = File('${folder.path}/$id.png');
    _writing = _writing.then((_) async {
      try {
        await (icon == null ? file.delete() : file.writeAsBytes(icon));
      } catch (_) {
        // A full or unwritable disk: the next start may show an older icon.
      }
    });
  }
}
