// Android only. Which seconds drew late, and what was busy then, as notes for
// bug reports (`LateDrawing.kt`).
import 'dart:async';
import 'dart:math';
import 'dart:ui' show FramePhase, FrameTiming;

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';

import 'relay_api.dart';

const _browserChannel = MethodChannel('app.relay/browser');

/// How many frames the window drew in one second on screen, pages included, and
/// whether any of them came late.
typedef DrawnSecond = ({int fps, bool late});

/// Android only. From now on adds a `screen` note named `late drawing` to
/// [recorder] for each second on screen in which a frame came late or the
/// main thread was held. The note stands at that second's end and says what
/// Relay drew (`relay`), what the window drew (`window`: the pages' frames,
/// and one for each of Relay's own) and how the phone was (`phone`). A smooth
/// second leaves no note.
///
/// Returns the last second drawn, smooth ones too: null until the first, and
/// for good before Android 12, which cannot tell.
ValueListenable<DrawnSecond?> noteLateDrawingOnAndroid(BugRecorder recorder) =>
    _LateDrawing(recorder)._last;

class _LateDrawing {
  _LateDrawing(this._recorder) {
    WidgetsBinding.instance.addTimingsCallback((frames) {
      if (_next != null) _frames.addAll(frames);
    });
    AppLifecycleListener(onShow: _start, onHide: _stop);
    _start();
  }

  /// How long passes between two questions to the phone. Flutter tells of a
  /// frame at most this long after it, so a second's frames are all known
  /// when the next second is.
  static const _second = Duration(seconds: 1);

  /// A second this long means that the main thread was held: it could not ask
  /// in time.
  static const _heldMs = 1100;

  final BugRecorder _recorder;

  /// Flutter's frames that no second has taken yet.
  final _frames = <FrameTiming>[];

  /// The next question, null while nothing is measured.
  Timer? _next;
  final _last = ValueNotifier<DrawnSecond?>(null);

  /// When Relay last came on screen. An answer that reaches back before it
  /// covers the time away.
  int _shownAt = 0;

  /// The newest second, until all of its frames are known.
  Json? _latest;

  void _start() {
    _stop();
    _shownAt = DateTime.now().millisecondsSinceEpoch;
    _next = Timer(Duration.zero, _ask);
  }

  void _stop() {
    _next?.cancel();
    _next = null;
    _latest = null;
    _frames.clear();
  }

  Future<void> _ask() async {
    final asking = _next;
    Json? second;
    try {
      second = await _browserChannel.invokeMapMethod('lateDrawing');
    } catch (_) {
      // Measuring must never trouble the user: it ends, as without an answer.
    }
    // Relay left the screen meanwhile.
    if (asking != _next) return;
    // This Android cannot tell.
    if (second == null) return _stop();
    _next = Timer(_second, _ask);
    if (_latest case final latest?) _note(latest);
    _latest = second;
    if (_onScreen(second)) {
      final window = second['window'] as Map;
      _last.value = (
        fps: _perSecond(window['frames'] as int, second),
        late: window['late'] != 0,
      );
    }
  }

  bool _onScreen(Json second) =>
      (second['at'] as int) - (second['ms'] as int) >= _shownAt;

  static int _perSecond(int frames, Json second) =>
      (frames * 1000 / (second['ms'] as int)).round();

  void _note(Json second) {
    final at = second['at'] as int, ms = second['ms'] as int;
    final window = second['window'] as Map, phone = second['phone'] as Map;
    final frames = _takeFramesUntil(at);
    if (!_onScreen(second)) return;
    final budget = 1000000 / (phone['hz'] as int);
    final late = frames
        .where((frame) => max(_uiTime(frame), _rasterTime(frame)) > budget)
        .length;
    if (late == 0 && window['late'] == 0 && ms <= _heldMs) return;
    int longest(int Function(FrameTiming) time) =>
        (frames.map(time).fold(0, max) / 1000).round();
    _recorder.add('screen', {
      'name': 'late drawing',
      'ms': ms,
      'relay': {
        'fps': _perSecond(frames.length, second),
        'late': late,
        'waitMs': longest((frame) => frame.vsyncOverhead.inMicroseconds),
        'buildMs': longest((frame) => frame.buildDuration.inMicroseconds),
        'rasterMs': longest(_rasterTime),
      },
      'window': {
        'fps': _perSecond(window.remove('frames') as int, second),
        ...window,
      },
      'phone': phone,
    }, at: DateTime.fromMillisecondsSinceEpoch(at));
  }

  List<FrameTiming> _takeFramesUntil(int at) {
    bool done(FrameTiming frame) =>
        frame.timestampInMicroseconds(FramePhase.rasterFinishWallTime) <=
        at * 1000;
    final taken = _frames.where(done).toList();
    _frames.removeWhere(done);
    return taken;
  }

  static int _uiTime(FrameTiming frame) =>
      (frame.vsyncOverhead + frame.buildDuration).inMicroseconds;
  static int _rasterTime(FrameTiming frame) =>
      frame.rasterDuration.inMicroseconds;
}
