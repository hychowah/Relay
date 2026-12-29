// Android only. The frame rate shown live on the screen, while its switch in
// Tools is on.
import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'android_late_drawing.dart';

/// Android only. Whether the frame rate shows, saved on the phone, and what it
/// shows: the last of [_seconds].
class FrameRate extends ChangeNotifier {
  FrameRate(this._prefs, this._seconds) : _on = _prefs.getBool(_key) ?? false {
    _seconds.addListener(_follow);
  }
  static const _key = 'frameRate';

  /// Below this, with none late, the screen stands still, and the number would
  /// only count its own redraws.
  static const _still = 5;

  final SharedPreferences _prefs;
  final ValueListenable<DrawnSecond?> _seconds;
  ({int fps, bool late})? _shown;

  /// When the label was drawn anew, in seconds not yet heard of.
  final _redraws = <DateTime>[];

  /// Null while the phone has not told of any second, as before Android 12.
  bool? get on => _seconds.value == null ? null : _on;
  bool _on;

  /// The frames drawn in the last second, 0 for a still screen, and whether
  /// any came late. Null while nothing is to be shown.
  ({int fps, bool late})? get shown => on == true ? _shown : null;

  void turn(bool on) {
    _on = on;
    unawaited(_prefs.setBool(_key, on));
    notifyListeners();
  }

  // Tells its listeners only of what looks different, so that the number does
  // not keep a still screen drawing.
  void _follow() {
    final second = _seconds.value!;
    _redraws.removeWhere((at) => at.isBefore(second.from));
    final few = second.fps < _still;
    // The late frame may be the label's own, which says nothing new.
    if (few && second.late && _redraws.any((at) => at.isBefore(second.to))) {
      return;
    }
    final next = few && !second.late
        ? (fps: 0, late: false)
        : (fps: second.fps, late: second.late);
    if (next == _shown) return;
    _shown = next;
    if (!_on) return;
    _redraws.add(DateTime.now());
    notifyListeners();
  }
}

/// [rate] as a small label that takes no touches, in the warning colour and
/// with a warning sign after a second in which a frame came late.
class FrameRateLabel extends StatelessWidget {
  const FrameRateLabel(this.rate, {super.key});
  final FrameRate rate;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: rate,
    builder: (context, _) {
      final shown = rate.shown;
      if (shown == null) return const SizedBox.shrink();
      final colors = Theme.of(context).colorScheme;
      final (back, front) = shown.late
          ? (colors.errorContainer, colors.onErrorContainer)
          : (colors.surfaceContainerHighest, colors.onSurface);
      return IgnorePointer(
        child: DecoratedBox(
          decoration: BoxDecoration(
            color: back,
            borderRadius: BorderRadius.circular(6),
          ),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 3),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              spacing: 4,
              children: [
                Icon(
                  shown.late ? Icons.warning_amber_rounded : Icons.speed,
                  size: 14,
                  color: front,
                ),
                Text(
                  shown.fps == 0 && !shown.late ? 'Still' : '${shown.fps} fps',
                  style: TextStyle(
                    color: front,
                    fontSize: 12,
                    fontFeatures: const [FontFeature.tabularFigures()],
                  ),
                ),
              ],
            ),
          ),
        ),
      );
    },
  );
}
