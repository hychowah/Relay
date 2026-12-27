import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';

/// One small file per tab in [folder], on this device only: never in the
/// saved session, never sent. A file goes when its tab leaves the session,
/// and none is written for a tab that is not in it. Changes happen in the
/// order they were asked for. Nothing here throws: when the disk fails, a tab
/// keeps its older file or has none. Listens for the workspace's whole life,
/// so it needs no dispose.
class TabFiles {
  TabFiles._(
    Listenable tabs,
    this._tabIds,
    this.folder,
    this._extension,
    this._ids,
  ) {
    tabs.addListener(_changed);
  }

  /// The files named by tab id and [extension] in [folder], made if missing.
  /// [tabIds] gives the tabs in the session, as `Workspace.sessionTabIds`
  /// does; it is asked again when [tabs] changes.
  static Future<TabFiles> open(
    Listenable tabs,
    Set<String> Function() tabIds,
    Directory folder,
    String extension,
  ) async {
    final ids = <String>{};
    try {
      await folder.create(recursive: true);
      await for (final file in folder.list()) {
        final name = file.uri.pathSegments.last;
        if (file is File && name.endsWith('.$extension')) {
          ids.add(name.substring(0, name.length - extension.length - 1));
        }
      }
    } catch (_) {
      // An unreadable folder holds no files.
    }
    return TabFiles._(tabs, tabIds, folder, extension, ids);
  }

  final Set<String> Function() _tabIds;
  final Directory folder;
  final String _extension;
  // The tab ids with a file once [_changes] is done.
  final Set<String> _ids;
  Future<void> _changes = Future.value();

  Iterable<String> get ids => _ids;
  bool has(String id) => _ids.contains(id);

  Future<Uint8List?> read(String id) async {
    await _changes;
    try {
      return has(id) ? await _file(id).readAsBytes() : null;
    } catch (_) {
      return null;
    }
  }

  /// Makes [bytes] the file of the tab with [id]; null deletes its file.
  Future<void> keep(String id, List<int>? bytes) {
    if (bytes == null) {
      if (!_ids.remove(id)) return _changes;
    } else {
      if (!_tabIds().contains(id)) return _changes;
      _ids.add(id);
    }
    return _changes = _changes.then((_) async {
      try {
        await (bytes == null
            ? _file(id).delete()
            : _file(id).writeAsBytes(bytes));
      } catch (_) {
        // A full or unwritable disk.
      }
    });
  }

  File _file(String id) => File('${folder.path}/$id.$_extension');

  void _changed() {
    if (_ids.isEmpty) return;
    for (final id in _ids.difference(_tabIds())) {
      keep(id, null);
    }
  }
}
