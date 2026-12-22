// Desktop only. Number shortcuts and their destinations on this device.
import 'dart:async';
import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'relay_api.dart';
import 'relay_keys.dart';
import 'workspace.dart';

enum TabKeyResult { bound, locked, unbound, refused }

/// Cmd+digit on the Mac, Ctrl+digit elsewhere. Another tab’s number shows it
/// on key-down. Only a fresh press on the shown tab can change its binding.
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

  static const holdDuration = Duration(milliseconds: 600);
  static const _savedKey = 'tabShortcuts';
  final Workspace _w;
  final SharedPreferences _prefs;
  final _bindings = <int, Json>{};
  late final AppLifecycleListener _lifecycle;
  String? _saved;
  ({int number, Duration? start, String shown, Stopwatch clock})? _press;
  ({
    TabKeyResult result,
    int number,
    int? replaced,
    String title,
    Stopwatch clock,
  })?
  _outcome;
  String? _outcomeShown;

  WorkspaceTab? get _shown =>
      (_w.splitShown ? _w.shownSplit : null) ?? _w.active;

  int? numberOf(WorkspaceTab tab) =>
      _bindings.entries.where((e) => e.value['id'] == tab.id).firstOrNull?.key;

  bool locked(int number) => _bindings[number]?['locked'] == true;

  /// Keep the last destination even after the tab (or split) disappears.
  void _remember() {
    final shown = _shown?.id;
    if (_press != null && _press!.shown != shown) cancelPress();
    if (_outcomeShown != shown) _outcome = null;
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

  /// The hold in progress, which locks or unbinds when it lasts long enough.
  ({int number, bool unbind, Stopwatch clock})? get holdFeedback {
    final press = _press;
    if (press == null || press.shown != _shown?.id) return null;
    return (
      number: press.number,
      unbind: locked(press.number),
      clock: press.clock,
    );
  }

  /// What the last press on the shown tab did; null once another tab shows.
  /// `number` is the tab's number after the press, or the one it lost, and
  /// `replaced` the number it gave up for this one. `clock` runs from the
  /// outcome; the view decides how long it shows.
  ({
    TabKeyResult result,
    int number,
    int? replaced,
    String title,
    Stopwatch clock,
  })?
  get outcome => _outcome;

  void _report(TabKeyResult result, int number, {int? replaced}) {
    final shown = _shown!;
    _outcomeShown = shown.id;
    _outcome = (
      result: result,
      number: number,
      replaced: replaced,
      title: shown.title,
      clock: _startClock(),
    );
  }

  Stopwatch _startClock() =>
      WidgetsBinding.instance.samplingClock.stopwatch()..start();

  void _begin(int number, Duration? start, ValueChanged<WorkspaceTab> show) {
    cancelPress();
    final binding = _bindings[number];
    final holder = _w.tabs.where((tab) => tab.id == binding?['id']).firstOrNull;
    if (holder != null && holder != _shown) {
      show(holder);
      return;
    }
    final destination = binding?['destination'] as Json?;
    if (holder == null && destination != null) {
      final opened = _w.reopenShortcut(destination);
      if (opened == null) return;
      binding!['id'] = opened.id;
      show(opened);
      return;
    }
    final shown = _shown;
    if (shown == null) return;
    // No length of hold moves a locked tab to another number, so it is
    // refused at once. Every press that starts can therefore act.
    final current = numberOf(shown);
    if (current != null && current != number && locked(current)) {
      _report(TabKeyResult.refused, current);
      notifyListeners();
      return;
    }
    _press = (
      number: number,
      start: start,
      shown: shown.id,
      clock: _startClock(),
    );
    notifyListeners();
  }

  void cancelPress() {
    if (_press == null) return;
    _press = null;
    notifyListeners();
  }

  void _finish(Duration? elapsed, ValueChanged<WorkspaceTab> show) {
    final press = _press!;
    cancelPress();
    if (elapsed != null && press.shown == _shown?.id) {
      _activate(press.number, elapsed >= holdDuration, show);
    }
  }

  /// WebView2 has already matched Ctrl and checked that its page is not
  /// fullscreen. It sends -1 on down, elapsed milliseconds on up, or -2 if
  /// it lost the press.
  void handlePageNumber(
    int number,
    int heldMs,
    ValueChanged<WorkspaceTab> show,
  ) {
    if (heldMs == -1) {
      _begin(number, null, show);
    } else if (_press?.number == number && _press?.start == null) {
      if (heldMs < 0) return cancelPress();
      // A coarse Windows timestamp can fall short after the ring has filled.
      final native = Duration(milliseconds: heldMs);
      final ring = _press!.clock.elapsed;
      _finish(ring > native ? ring : native, show);
    }
  }

  /// Switch on key-down or change a binding on release of either key.
  /// Repeats never start another action.
  bool handle(KeyEvent event, ValueChanged<WorkspaceTab> show) {
    final pending = _press;
    if (pending?.start case final start?) {
      final digit = RelayKey.tabNumber.keys[pending!.number].$1;
      final modifierUp =
          event is KeyUpEvent &&
          (event.logicalKey == LogicalKeyboardKey.metaLeft ||
              event.logicalKey == LogicalKeyboardKey.metaRight ||
              event.logicalKey == LogicalKeyboardKey.controlLeft ||
              event.logicalKey == LogicalKeyboardKey.controlRight);
      if (event is KeyUpEvent && (event.physicalKey == digit || modifierUp)) {
        _finish(event.synthesized ? null : event.timeStamp - start, show);
        return event.physicalKey == digit;
      }
      if (event is KeyDownEvent) cancelPress();
    }
    final number = RelayKey.tabNumber.match(event);
    if (number == null) return false;
    if (event is KeyDownEvent && !event.synthesized) {
      _begin(number, event.timeStamp, show);
    }
    return true;
  }

  void _activate(int number, bool held, ValueChanged<WorkspaceTab> show) {
    final shown = _shown!;
    final prior = numberOf(shown);
    if (prior == number && locked(number) && !held) {
      _report(TabKeyResult.refused, number);
      show(shown);
    } else if (prior == number && held && !locked(number)) {
      _bindings[number]!['locked'] = true;
      _report(TabKeyResult.locked, number);
    } else if (prior == number) {
      _bindings.remove(number);
      _report(TabKeyResult.unbound, number);
    } else {
      _bindings.remove(prior);
      _bindings[number] = {'id': shown.id, if (held) 'locked': true};
      _report(
        held ? TabKeyResult.locked : TabKeyResult.bound,
        number,
        replaced: prior,
      );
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
