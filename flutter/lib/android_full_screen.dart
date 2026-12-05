// Android only. Full screen: the system status bar hides while it is on;
// Android's navigation bar stays.
import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

const _browserChannel = MethodChannel('app.relay/browser');

/// Android only. Whether the status bar hides, saved on the phone. The
/// window hides it (`StatusBar.kt`): Android ignores Flutter's
/// `SystemChrome` modes in an app that targets SDK 36.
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

  void _apply() => unawaited(
    _browserChannel.invokeMethod<void>('hideStatusBar', {'hidden': _on}),
  );
}
