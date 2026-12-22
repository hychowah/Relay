// The order tabs were shown in, and the previous-tab key, which goes by it.
import 'package:flutter/services.dart';

import 'relay_keys.dart';
import 'workspace.dart';

/// The order tabs and splits were shown in, remembered for this run only,
/// for the toolbar's open pages and the phone's tab list. The phone bar's
/// previous-tab button and Ctrl+` (Cmd+` on the Mac) show the tab or split
/// shown just before the current one, so pressing again flips back. A tab
/// that was closed is skipped.
class PreviousTab {
  PreviousTab(this._w) {
    _w.addListener(_note);
    _note();
  }

  final Workspace _w;
  // The tabs and splits shown so far, latest first: the first shows now.
  final _shown = <WorkspaceTab>[];

  void _note() {
    _shown.removeWhere((tab) => !_w.tabs.contains(tab));
    final now = (_w.splitShown ? _w.shownSplit : null) ?? _w.active;
    if (now == null || _shown.firstOrNull == now) return;
    _shown
      ..remove(now)
      ..insert(0, now);
  }

  /// The tab or split shown just before the current one, if any.
  WorkspaceTab? get before => _shown.length > 1 ? _shown[1] : null;

  /// Whether [event] is the key, which then stays Relay's. A fresh press
  /// calls [show] with the tab or split to go back to, if there is one; a
  /// held key goes back once.
  bool handle(KeyEvent event, ValueChanged<WorkspaceTab> show) {
    if (!RelayKey.previousTab.accepts(event)) return false;
    if (before case final tab? when event is KeyDownEvent) show(tab);
    return true;
  }

  /// Every open tab and split by last use: the one shown now, then those
  /// shown before it this run, latest first, then the rest in strip order.
  List<WorkspaceTab> get byLastUse => [
    ..._shown,
    ..._w.tabs.where((tab) => !_shown.contains(tab)),
  ];

  void dispose() => _w.removeListener(_note);
}
