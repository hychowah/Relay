import 'workspace.dart';

/// Tells each Browser page whether its tab is shown, so that in the
/// background only the shown pages trace the mouse ([PageTrace]). Create one
/// for the workspace's life.
class ShownPageTraces {
  ShownPageTraces(this._w) {
    _w.addListener(_follow);
    _follow();
  }

  final Workspace _w;

  void _follow() {
    final shown = _w.shownTabs;
    for (final tab in _w.tabs) {
      tab.loadedPage?.browser?.shown = shown.contains(tab);
    }
  }
}
