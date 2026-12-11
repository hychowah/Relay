// Desktop only. Number shortcuts and their destinations on this device.
import 'dart:async';
import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'relay_api.dart';
import 'relay_keys.dart';
import 'workspace.dart';

/// Cmd+digit on the Mac, Ctrl+digit elsewhere. A tap assigns, shows or
/// clears a number. A hold locks it, or frees an already locked number.
/// The destination stays on this device when the tab closes.
class TabKeys extends ChangeNotifier {
  TabKeys(this._w, this._prefs) {
    final saved = _prefs.getString(_savedKey) ?? _prefs.getString('tabKeys');
    if (saved != null) {
      for (final MapEntry(:key, :value)
          in (jsonDecode(saved) as Json).entries) {
        // Older builds saved only an id. An open tab (even one restored
        // late) supplies its destination. A closed one leaves its number free.
        _bindings[int.parse(key)] = value is String
            ? {'id': value}
            : value as Json;
      }
    }
    _w.addListener(_remember);
    _remember();
    _lifecycle = AppLifecycleListener(onInactive: cancelPress);
  }

  static const _savedKey = 'tabShortcuts';
  final Workspace _w;
  final SharedPreferences _prefs;
  final _bindings = <int, Json>{};
  late final AppLifecycleListener _lifecycle;
  String? _saved;
  ({int number, Duration start, String? shown})? _press;

  WorkspaceTab? get _shown =>
      (_w.splitShown ? _w.shownSplit : null) ?? _w.active;

  int? numberOf(WorkspaceTab tab) =>
      _bindings.entries.where((e) => e.value['id'] == tab.id).firstOrNull?.key;

  bool locked(int number) => _bindings[number]?['locked'] == true;

  /// Keep the last destination even after the tab (or split) disappears.
  void _remember() {
    // Registered apps have one tab. When a numbered blank becomes an
    // already bound app, keep the blank’s shortcut available to reopen it.
    for (final binding in _bindings.values) {
      if (binding['destination'] case {
        'tabs': [{'appId': final String appId}],
      }) {
        final open = _w.tabs
            .where((tab) => !tab.isBrowser && tab.appId == appId)
            .firstOrNull;
        if (open == null || binding['id'] == open.id) continue;
        final previous = _bindings[numberOf(open)];
        if (previous != null) {
          previous.remove('id');
          (previous['destination']?['tabs'] as List?)?.last.remove('id');
        }
        binding['id'] = open.id;
      }
    }
    for (final binding in _bindings.values) {
      final tab = _w.tabs.where((tab) => tab.id == binding['id']).firstOrNull;
      if (tab != null) {
        binding['destination'] = _w.shortcutDestination(tab);
      } else if (binding['destination'] case final Json destination) {
        _w.rememberShortcutPanes(destination);
      }
    }
    final saved = jsonEncode({
      for (final e in _bindings.entries) '${e.key}': e.value,
    });
    if (saved == _saved) return;
    _saved = saved;
    unawaited(_prefs.setString(_savedKey, saved));
  }

  void cancelPress() => _press = null;

  /// Finish on release of either half of the chord. A physical press
  /// performs exactly one action regardless of the system key-repeat rate.
  bool handle(KeyEvent event, ValueChanged<WorkspaceTab> show) {
    final pending = _press;
    if (pending != null) {
      final digit = RelayKey.tabNumber.keys[pending.number].$1;
      final modifierUp =
          event is KeyUpEvent &&
          (event.logicalKey == LogicalKeyboardKey.metaLeft ||
              event.logicalKey == LogicalKeyboardKey.metaRight ||
              event.logicalKey == LogicalKeyboardKey.controlLeft ||
              event.logicalKey == LogicalKeyboardKey.controlRight);
      if (event is KeyUpEvent && (event.physicalKey == digit || modifierUp)) {
        cancelPress();
        if (!event.synthesized && _shown?.id == pending.shown) {
          _activate(
            pending.number,
            event.timeStamp - pending.start >=
                const Duration(milliseconds: 600),
            show,
          );
        }
        return event.physicalKey == digit;
      }
      if (event is KeyDownEvent) cancelPress();
    }
    final number = RelayKey.tabNumber.match(event);
    if (number == null) return false;
    if (event is KeyDownEvent && !event.synthesized) {
      _press = (number: number, start: event.timeStamp, shown: _shown?.id);
    }
    return true;
  }

  void _activate(int number, bool held, ValueChanged<WorkspaceTab> show) {
    final binding = _bindings[number];
    final holder = _w.tabs.where((tab) => tab.id == binding?['id']).firstOrNull;
    final destination = binding?['destination'] as Json?;
    final shown = _shown;
    if (held && locked(number)) {
      _bindings.remove(number);
    } else if (held && (holder != null || destination != null)) {
      binding!['locked'] = true;
    } else if (holder != null) {
      if (holder != shown || locked(number)) {
        show(holder);
        return;
      }
      _bindings.remove(number);
    } else if (destination != null) {
      final opened = _w.reopenShortcut(destination);
      if (opened == null) return;
      binding!['id'] = opened.id;
      show(opened);
    } else {
      if (shown == null) return;
      final prior = numberOf(shown);
      if (prior != null && locked(prior)) return;
      _bindings.remove(prior);
      _bindings[number] = {'id': shown.id, if (held) 'locked': true};
    }
    _remember();
    notifyListeners();
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    _w.removeListener(_remember);
    super.dispose();
  }
}
