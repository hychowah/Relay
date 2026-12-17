// The previous-tab key and the order tabs were shown in, which it goes by.
import 'package:flutter/services.dart';

import 'relay_keys.dart';
import 'workspace.dart';

/// Ctrl+` (Cmd+` on the Mac): shows the tab or split shown just before the
/// current one, so pressing it again flips back. A tab that was closed is
/// skipped. Remembered for this run only.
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

  /// Whether [event] is the key, which then stays Relay's. A fresh press
  /// calls [show] with the tab or split to go back to, if there is one; a
  /// held key goes back once.
  bool handle(KeyEvent event, ValueChanged<WorkspaceTab> show) {
    if (!RelayKey.previousTab.accepts(event)) return false;
    if (event is KeyDownEvent && _shown.length > 1) show(_shown[1]);
    return true;
  }

  void dispose() => _w.removeListener(_note);
}
