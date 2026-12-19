// Android only. The phone's reload of the shown tab, and what the phone shows
// while it runs.
import 'dart:async';

import 'package:flutter/foundation.dart';

import 'page_surface.dart';
import 'tab_pill.dart';
import 'workspace.dart';

/// Android only. The phone's reload of the shown tab, and what the phone
/// shows while it runs. Holding the pill, Tools → Reload and a failed page's
/// Try again all call [reload]. An app tab's page is pictured just before the
/// reload drops it; the picture stands in for the page until the tab is back
/// on the screen it was on. The picture stays in memory, is never saved, sent
/// or recorded, and goes when the reload ends.
class PhoneReload extends ChangeNotifier {
  PhoneReload(this.workspace);
  final Workspace workspace;
  final _reloads = <WorkspaceTab>{};
  final _pictures = <WorkspaceTab, Uint8List>{};
  // The Browser page whose reload failed, by tab, until its next load;
  // held weakly, so a closed tab and its page go together.
  final _failed = Expando<PageSurface>();
  var _disposed = false;

  /// Reloads the shown tab ([Workspace.reload]); ends when it is back: an app
  /// tab with its view restored, a Browser page when its next load ends. A
  /// reload asked while one runs on the same tab returns at once, as does
  /// one for a tab with nothing to reload ([canReload]).
  Future<void> reload() async {
    final tab = workspace.active;
    if (!canReload(tab) || !_reloads.add(tab!)) return;
    _failed[tab] = null;
    notifyListeners();
    try {
      final page = tab.loadedPage;
      if (!tab.isBrowser && page != null && page.canCapture) {
        try {
          _pictures[tab] = await page.snapshot();
        } catch (_) {
          // Without a picture the page shows the plain spinner.
        }
      }
      // The tab may have changed while the picture was taken.
      if (workspace.active != tab) return;
      final browser = tab.isBrowser ? page?.browser : null;
      if (browser == null) {
        await workspace.reload();
      } else if (await _reloadPage(browser)) {
        _failedUntilNextLoad(tab, page!, browser.loadProgress);
      }
    } finally {
      _reloads.remove(tab);
      _pictures.remove(tab);
      if (!_disposed) notifyListeners();
    }
  }

  /// Whether [tab] has a page to reload: a new tab has none.
  bool canReload(WorkspaceTab? tab) =>
      tab != null && (tab.page != null || tab.unloaded != null);

  /// [tab]'s reload as the phone shows it: reloading from the ask to the end,
  /// including a restored or unloaded tab loading again when shown; failed
  /// while [WorkspaceTab.reloadFailed], and after a Browser page's reload
  /// failed until the page's next load.
  ReloadState stateOf(WorkspaceTab tab) =>
      _reloads.contains(tab) || tab.reloading != null
      ? ReloadState.reloading
      : tab.reloadFailed || (tab.page != null && _failed[tab] == tab.page)
      ? ReloadState.failed
      : ReloadState.none;

  /// The picture of [tab]'s old page while its reload runs; null otherwise.
  Uint8List? pictureOf(WorkspaceTab tab) => _pictures[tab];

  // Reloads the shown Browser page and waits for its next load to end;
  // true when the reload failed. A reload refused before any load starts,
  // such as a VPN tab whose route failed, fails; one whose load never
  // starts ends without it.
  Future<bool> _reloadPage(BrowserSurface page) async {
    final load = page.loadProgress;
    final started = Completer<void>(), ended = Completer<void>();
    void follow() {
      if (load.value != null) {
        if (!started.isCompleted) started.complete();
      } else if (started.isCompleted && !ended.isCompleted) {
        ended.complete();
      }
    }

    follow();
    load.addListener(follow);
    try {
      final error = workspace.error;
      await workspace.reload();
      if (!started.isCompleted) {
        // A repeated refusal sets the same text again, as a new string.
        if (!identical(workspace.error, error)) return true;
        await started.future.timeout(_startWait, onTimeout: () {});
        if (!started.isCompleted) return false;
      }
      await ended.future;
      return page.loadFailed;
    } finally {
      load.removeListener(follow);
    }
  }

  static const _startWait = Duration(seconds: 10);

  // Shows [tab]'s reload of [page] as failed until [load] starts again.
  void _failedUntilNextLoad(
    WorkspaceTab tab,
    PageSurface page,
    ValueListenable<double?> load,
  ) {
    _failed[tab] = page;
    void next() {
      if (load.value == null) return;
      load.removeListener(next);
      if (_failed[tab] != page) return;
      _failed[tab] = null;
      if (!_disposed) notifyListeners();
    }

    load.addListener(next);
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}
