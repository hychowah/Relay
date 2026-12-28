// Desktop only. Keeps a press from deciding about what only just came.
import 'dart:async';

/// Whether a press can be meant for what is shown. In the first moment it was
/// still meant for what stood there before.
class JustCame {
  Object? _shown;
  Timer? _timer;

  /// Hears what is shown now. Null: nothing that a press can be meant for.
  void shows(Object? what) {
    if (what == _shown) return;
    _shown = what;
    _timer?.cancel();
    _timer = Timer(const Duration(milliseconds: 400), () {});
  }

  bool get counts => _shown != null && !_timer!.isActive;
  void dispose() => _timer?.cancel();
}
