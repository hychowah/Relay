// Desktop only. The address-field experiment uses the same open tabs as the strip.
import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'browser_route.dart';
import 'workspace.dart';

/// Device-local opt-in, desktop only. While on, an address the user opens,
/// typed or a link followed in a Browser page, in chat or in an app, shows
/// the open Browser tab that shows exactly that address on the same network
/// ([tabShowing]), else opens in a new tab; Relay's tab limits unload or
/// close what grows. The workspace still owns the pages, their routes and
/// their lifetimes.
class AddressSwitching extends ChangeNotifier {
  AddressSwitching(this._prefs) : _on = _prefs.getBool(_key) ?? false;
  static const _key = 'addressSwitching';
  final SharedPreferences _prefs;
  bool _on;
  bool get on => _on;

  void turn(bool value) {
    if (value == _on) return;
    _on = value;
    unawaited(_prefs.setBool(_key, value));
    notifyListeners();
  }

  /// The open Browser tab on [route] that shows exactly [url], its query and
  /// fragment included: the selected tab, else the one used last. Null while
  /// the mode is off. Going to it never navigates the page, so its live
  /// state and Back history survive.
  WorkspaceTab? tabShowing(Workspace w, Uri url, BrowserRoute route) {
    if (!_on) return null;
    final destination = _withRoot(route.displayAddress(url));
    WorkspaceTab? best;
    for (final tab in w.tabs) {
      if (!tab.isBrowser || tab.route != route || tab.address == null) {
        continue;
      }
      final address = Uri.tryParse(tab.address!);
      if (address == null || _withRoot(address) != destination) {
        continue;
      }
      if (tab == w.active) return tab;
      if (best == null || tab.used > best.used) best = tab;
    }
    return best;
  }

  static Uri _withRoot(Uri url) =>
      url.path.isEmpty ? url.replace(path: '/') : url;
}
