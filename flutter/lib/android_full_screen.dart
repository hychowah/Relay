// Android only. Full screen: the system status bar hides while it is on;
// Android's navigation bar stays.
import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Android only. Whether the status bar hides, saved on the phone.
class FullScreen extends ChangeNotifier {
  FullScreen(this._prefs) : _on = _prefs.getBool(_key) ?? false {
    _apply();
  }
  static const _key = 'fullScreen';
  final SharedPreferences _prefs;

  bool get on => _on;
  bool _on;

  void turn(bool on) {
    if (on == _on) return;
    _on = on;
    unawaited(_prefs.setBool(_key, on));
    _apply();
    notifyListeners();
  }

  // Flutter applies the mode again each time the app returns to the front.
  void _apply() => unawaited(
    SystemChrome.setEnabledSystemUIMode(
      SystemUiMode.manual,
      overlays: _on ? const [SystemUiOverlay.bottom] : SystemUiOverlay.values,
    ),
  );
}
