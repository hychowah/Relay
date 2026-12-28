import 'package:flutter/foundation.dart';

import 'pages/pages.dart';
import 'relay_records.dart';

/// Each registered app's own icon, shrunk as a site icon is
/// ([SiteIcon.shrink]), for the places that list an app or its tabs; an app
/// without one shows the grid. Read again with the app list ([follow]), so a
/// redeployed app's new icon shows without reinstalling Relay. The service
/// fetches the bytes from the app; this device never asks the app for them.
class AppIcons {
  AppIcons(this._read, this._changed);

  /// App id's icon as a PNG, null when it has none; throws when it cannot be
  /// read now.
  final Future<Uint8List?> Function(String id) _read;

  /// Called when an icon changes.
  final void Function() _changed;
  final _icons = <String, Uint8List>{};
  // Each icon as it was read, so an unchanged one is not decoded again.
  final _bytes = <String, Uint8List>{};
  // The apps the last read answered for.
  var _known = <String>{};
  int _reads = 0;

  /// The icon of app [id]; null shows the grid.
  Uint8List? of(String? id) => _icons[id];

  /// Whether [of] is the last word on app [id]'s icon, so an icon kept from
  /// before no longer stands in: false until a read answers for the app, and
  /// while it cannot be read and had none.
  bool known(String? id) => _known.contains(id);

  /// Reads the icon of each v2 app in [apps] with a view, the Browser aside,
  /// asking the service every time, since only it knows whether an app's
  /// manifest names one. An app that names none, or whose icon does not
  /// decode, loses its icon; one that cannot be read now keeps the one it had.
  /// A newer read replaces one still under way.
  Future<void> follow(List<WorkspaceApp> apps) async {
    final read = ++_reads;
    final ids = [
      for (final app in apps)
        if (app.protocolVersion == 2 && app.hasView && !app.isBrowser) app.id,
    ];
    final unread = <String>{};
    final found = await Future.wait([
      for (final id in ids)
        _read(id).catchError((Object _) {
          unread.add(id);
          return _bytes[id];
        }),
    ]);
    final icons = <String, Uint8List>{}, bytes = <String, Uint8List>{};
    for (final (index, id) in ids.indexed) {
      final got = found[index];
      if (got == null) continue;
      final icon = listEquals(got, _bytes[id])
          ? _icons[id]
          : await SiteIcon.shrink(got);
      if (icon == null) continue;
      icons[id] = icon;
      bytes[id] = got;
    }
    if (read != _reads) return;
    final known = {
      for (final id in ids)
        if (!unread.contains(id) || icons.containsKey(id)) id,
    };
    final changed =
        !setEquals(known, _known) ||
        icons.length != _icons.length ||
        icons.entries.any((icon) => !identical(icon.value, _icons[icon.key]));
    _known = known;
    _icons
      ..clear()
      ..addAll(icons);
    _bytes
      ..clear()
      ..addAll(bytes);
    if (changed) _changed();
  }
}
