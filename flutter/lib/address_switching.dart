// Desktop only. The address-field experiment uses the same open tabs as the strip.
import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'workspace.dart';

/// Device-local opt-in. Switching it changes how a destination is chosen;
/// the workspace still owns the pages, their routes and their lifetimes.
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

  /// An exact destination includes the network, query and fragment. Reusing
  /// it never navigates the page, so its live state and Back history survive.
  WorkspaceTab? matching(Workspace w, Uri url) {
    final network = w.typedRoute(url, w.active);
    final destination = _withRoot(network.displayAddress(url));
    WorkspaceTab? best;
    for (final tab in w.tabs) {
      if (!tab.isBrowser || tab.route != network || tab.address == null) {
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
