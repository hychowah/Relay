// Desktop only. Number shortcuts and their destinations on this device.
import 'dart:async';
import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'relay_api.dart';
import 'relay_keys.dart';
import 'workspace.dart';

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
  ({int number, Duration? start, String? shown, Stopwatch clock})? _press;

  WorkspaceTab? get _shown =>
      (_w.splitShown ? _w.shownSplit : null) ?? _w.active;

  int? numberOf(WorkspaceTab tab) =>
      _bindings.entries.where((e) => e.value['id'] == tab.id).firstOrNull?.key;

  bool locked(int number) => _bindings[number]?['locked'] == true;

  /// Keep the last destination even after the tab (or split) disappears.
  void _remember() {
    if (_press != null && _press!.shown != _shown?.id) cancelPress();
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

  /// Feedback is shown only for a hold that can actually lock or unbind.
  ({int number, bool unbind, Stopwatch clock})? get holdFeedback {
    final press = _press;
    if (press == null || press.shown != _shown?.id) return null;
    final shown = _shown;
    final current = shown == null ? null : numberOf(shown);
    if (_bindings[press.number]?['destination'] == null &&
        (shown == null || (current != null && locked(current)))) {
      return null;
    }
    return (
      number: press.number,
      unbind: locked(press.number),
      clock: press.clock,
    );
  }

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
    _press = (
      number: number,
      start: start,
      shown: _shown?.id,
      clock: WidgetsBinding.instance.samplingClock.stopwatch()..start(),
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
    final shown = _shown;
    if (shown == null) return;
    if (numberOf(shown) == number) {
      if (held && !locked(number)) {
        _bindings[number]!['locked'] = true;
      } else if (!held && locked(number)) {
        show(shown);
        return;
      } else {
        _bindings.remove(number);
      }
    } else {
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

/// A hold stays pending until release, even when the ring has filled.
class ShortcutHoldRing extends StatefulWidget {
  const ShortcutHoldRing({
    super.key,
    required this.number,
    required this.unbind,
    required this.clock,
  });
  final int number;
  final bool unbind;
  final Stopwatch clock;

  @override
  State<ShortcutHoldRing> createState() => _ShortcutHoldRingState();
}

class _ShortcutHoldRingState extends State<ShortcutHoldRing>
    with SingleTickerProviderStateMixin {
  late final progress =
      AnimationController(
        vsync: this,
        duration: TabKeys.holdDuration,
        // This measures a physical gesture, including with reduced motion on.
        animationBehavior: AnimationBehavior.preserve,
      )..forward(
        from:
            (widget.clock.elapsedMicroseconds /
                    TabKeys.holdDuration.inMicroseconds)
                .clamp(0.0, 1.0),
      );

  @override
  void dispose() {
    progress.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return IgnorePointer(
      child: AnimatedBuilder(
        animation: progress,
        builder: (context, _) {
          // Quick taps should not flash a hold indicator.
          if (progress.value < .15) return const SizedBox.shrink();
          final action = widget.unbind ? 'unbind' : 'lock';
          final label = progress.value >= 1
              ? 'Release to $action'
              : 'Hold to $action';
          return Semantics(
            label: '$label shortcut ${widget.number}',
            excludeSemantics: true,
            child: Material(
              elevation: 4,
              color: colors.surface,
              shape: StadiumBorder(side: BorderSide(color: colors.outline)),
              child: Padding(
                padding: const EdgeInsets.fromLTRB(8, 6, 14, 6),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    SizedBox.square(
                      dimension: 30,
                      child: Stack(
                        alignment: Alignment.center,
                        children: [
                          Positioned.fill(
                            child: CircularProgressIndicator(
                              value: progress.value,
                              strokeWidth: 2.5,
                              strokeCap: StrokeCap.round,
                              backgroundColor: colors.outlineVariant,
                              color: colors.primary,
                            ),
                          ),
                          Text(
                            '${widget.number}',
                            style: Theme.of(context).textTheme.labelLarge,
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(width: 8),
                    Text(label, style: Theme.of(context).textTheme.labelLarge),
                  ],
                ),
              ),
            ),
          );
        },
      ),
    );
  }
}
