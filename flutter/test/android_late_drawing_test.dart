import 'dart:ui' show FrameTiming;

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/android_late_drawing.dart';
import 'package:relay_flutter/relay_api.dart';

void main() {
  const second = Duration(seconds: 1);
  late BugRecorder recorder;
  late ValueListenable<DrawnSecond?> drawn;
  late DateTime began;
  late int asked;
  late Map<int, Map<String, Object?>?> answers;

  // The phone's answer number [number], for the second that ends then.
  Map<String, Object?> answer(int number, {int ms = 1000, int late = 0}) => {
    'at': began.add(second * number).millisecondsSinceEpoch,
    'ms': ms,
    'window': {'frames': 60, 'late': late, 'longestMs': 5},
    'phone': {'hz': 100, 'heat': 'none'},
  };

  // A frame of Flutter's that was done [after] the start.
  FrameTiming frame({
    required Duration after,
    int waitMs = 0,
    int buildMs = 2,
    int rasterMs = 2,
  }) {
    final built = (waitMs + buildMs) * 1000;
    return FrameTiming(
      vsyncStart: 0,
      buildStart: waitMs * 1000,
      buildFinish: built,
      rasterStart: built,
      rasterFinish: built + rasterMs * 1000,
      rasterFinishWallTime: began.add(after).microsecondsSinceEpoch,
    );
  }

  Future<void> start(WidgetTester tester) async {
    recorder = BugRecorder()..keepRecent();
    addTearDown(recorder.stop);
    began = DateTime.now().add(second);
    asked = 0;
    answers = {};
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      const MethodChannel('app.relay/browser'),
      (call) async {
        if (call.method != 'lateDrawing') return null;
        final number = asked++;
        return answers.containsKey(number) ? answers[number] : answer(number);
      },
    );
    drawn = noteLateDrawingOnAndroid(recorder);
    await tester.pump(Duration.zero);
  }

  void setState(WidgetTester tester, List<AppLifecycleState> states) =>
      states.forEach(tester.binding.handleAppLifecycleStateChanged);

  void leave(WidgetTester tester) =>
      setState(tester, [AppLifecycleState.inactive, AppLifecycleState.hidden]);

  // First, since the meters of the tests before it would come back as well:
  // Relay starts one, for good.
  testWidgets('time off screen is neither measured nor noted', (tester) async {
    await start(tester);
    await tester.pump(second);
    leave(tester);
    final before = asked;
    await tester.pump(second * 5);
    expect(asked, before);

    // The first answer after the return covers the time away.
    answers[before] = answer(before, ms: 60000, late: 9);
    setState(tester, [AppLifecycleState.inactive, AppLifecycleState.resumed]);
    await tester.pump(Duration.zero);
    await tester.pump(second);
    await tester.pump(second);
    leave(tester);
    expect(asked, before + 3);
    expect(recorder.events, isEmpty);
  });

  testWidgets("a late frame stands in its own second's note", (tester) async {
    await start(tester);
    // Flutter tells of it in the second after the one it was drawn in.
    await tester.pump(second);
    tester.binding.platformDispatcher.onReportTimings!([
      frame(after: const Duration(milliseconds: 900), waitMs: 3, buildMs: 40),
      frame(after: const Duration(milliseconds: 1500)),
    ]);
    await tester.pump(second);
    await tester.pump(second);
    leave(tester);

    final note = recorder.events.single;
    expect(note['type'], 'screen');
    expect(note['name'], 'late drawing');
    expect(
      DateTime.parse(note['at'] as String).millisecondsSinceEpoch,
      answer(1)['at'],
    );
    expect(note['relay'], {
      'fps': 1,
      'late': 1,
      'waitMs': 3,
      'buildMs': 40,
      'rasterMs': 2,
    });
    expect(note['window'], {'fps': 60, 'late': 0, 'longestMs': 5});
    expect(note['phone'], {'hz': 100, 'heat': 'none'});
  });

  testWidgets("the rate counts Flutter's frames where the window has none", (
    tester,
  ) async {
    await start(tester);
    answers[1] = {
      ...answer(1),
      'window': {'frames': 0, 'late': 0},
    };
    await tester.pump(second);
    tester.binding.platformDispatcher.onReportTimings!([
      for (var i = 0; i < 90; i++)
        frame(
          after: Duration(milliseconds: 5 + i * 10),
          buildMs: i == 0 ? 40 : 2,
        ),
    ]);
    await tester.pump(second);
    final slow = drawn.value!;
    expect((slow.fps, slow.late), (90, true));
    expect(slow.to.difference(slow.from), second);

    // With native layers the window's count holds Flutter's too.
    tester.binding.platformDispatcher.onReportTimings!([
      for (var i = 0; i < 30; i++)
        frame(after: Duration(milliseconds: 1005 + i * 30)),
    ]);
    await tester.pump(second);
    final smooth = drawn.value!;
    expect((smooth.fps, smooth.late), (60, false));
    leave(tester);
  });

  testWidgets('a page drawn late and a held main thread are noted', (
    tester,
  ) async {
    await start(tester);
    answers[1] = answer(1, late: 4);
    answers[3] = answer(3, ms: 1500);
    for (var i = 0; i < 5; i++) {
      await tester.pump(second);
    }
    leave(tester);

    expect(recorder.events.map((note) => note['ms']), [1000, 1500]);
    expect((recorder.events.last['window'] as Map)['fps'], 40);
  });

  testWidgets('a phone that cannot tell is not asked again', (tester) async {
    await start(tester);
    answers[1] = null;
    await tester.pump(second * 1);
    await tester.pump(second * 5);
    expect(asked, 2);
    leave(tester);
  });
}
