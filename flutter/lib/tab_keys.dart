// Desktop only. Number keys that give a tab a key and jump back to it.
import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'relay_keys.dart';
import 'workspace.dart';

/// Desktop only. Number keys for tabs: Cmd+0–9 on the Mac, Ctrl+0–9
/// elsewhere, matched by the key's place on the keyboard (the top digit
/// row), whatever the layout. A press on a number no open tab holds gives
/// it to the shown tab (a split on screen is one tab), freeing any number
/// that tab held; a press on the shown tab's own number frees it; a press on
/// another open tab's number shows that tab. A tab holds at most one number.
/// Numbers follow tab ids and are saved on this device, so they survive a
/// restart; a closed tab's number is free, and a copy of another device's
/// tabs carries none.
/// Create after the workspace.
class TabKeys extends ChangeNotifier {
  TabKeys(this._w, this._prefs) {
    if (_prefs.getString(_savedKey) case final saved?) {
      final numbers = jsonDecode(saved) as Map<String, dynamic>;
      for (final MapEntry(:key, :value) in numbers.entries) {
        _ids[int.parse(key)] = value as String;
      }
    }
  }

  static const _savedKey = 'tabKeys';
  final Workspace _w;
  final SharedPreferences _prefs;
  // Each number's tab id. An id no open tab has leaves the number free; it
  // stays saved until the number is given again, which needs no clean-up
  // when tabs close and keeps the number of a tab a restore adds late.
  final _ids = <int, String>{};

  /// The number [tab] holds, if any.
  int? numberOf(WorkspaceTab tab) =>
      _ids.entries.where((entry) => entry.value == tab.id).firstOrNull?.key;

  /// Whether [event] is a tab key. If it is, handles it: binds or frees
  /// the shown tab's number (and notifies), or calls [show] with the tab
  /// that holds the number. A held key's repeats are taken and do nothing.
  bool handle(KeyEvent event, ValueChanged<WorkspaceTab> show) {
    final number = RelayKey.tabNumber.match(event);
    if (number == null) return false;
    if (event is KeyRepeatEvent) return true;
    final holder = _w.tabs.where((tab) => tab.id == _ids[number]).firstOrNull;
    final shown = (_w.splitShown ? _w.shownSplit : null) ?? _w.active;
    if (holder != null && holder != shown) {
      show(holder);
      return true;
    }
    if (shown == null) return true;
    if (holder == shown) {
      _ids.remove(number);
    } else {
      _ids
        ..removeWhere((_, id) => id == shown.id)
        ..[number] = shown.id;
    }
    unawaited(
      _prefs.setString(
        _savedKey,
        jsonEncode(_ids.map((n, id) => MapEntry('$n', id))),
      ),
    );
    notifyListeners();
    return true;
  }
}
