import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/android_frame_rate.dart';
import 'package:relay_flutter/android_full_screen.dart';
import 'package:relay_flutter/android_late_drawing.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/phone_bar_hiding.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/fixture.dart';

void main() {
  testWidgets('Show frame rate under Tools shows it live and is saved', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      const MethodChannel('app.relay/browser'),
      (_) async => null,
    );
    final f = Fixture();
    await f.w.start();
    tester.view
      ..physicalSize = const Size(400, 800)
      ..devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final seconds = ValueNotifier<DrawnSecond?>(null);
    final rate = FrameRate(prefs, seconds);
    // A second that ends at [end], or else long before the label was drawn.
    var ago = 0;
    void hear(int fps, {bool late = false, DateTime? end}) {
      final to = end ?? DateTime(2026).add(Duration(seconds: ++ago));
      seconds.value = (
        from: to.subtract(const Duration(seconds: 1)),
        to: to,
        fps: fps,
        late: late,
      );
    }

    await tester.pumpWidget(
      RelayApp(
        workspace: f.w,
        saveDraft: (_) async {},
        fullScreen: FullScreen(prefs),
        frameRate: rate,
        phoneBar: PhoneBarHiding(),
      ),
    );
    await tester.pumpAndSettle();

    Future<void> openAppearance() async {
      await tester.tap(find.byTooltip('Tools'));
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.text('Appearance'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Appearance'));
      await tester.pumpAndSettle();
    }

    await openAppearance();
    // A phone that cannot tell has no switch.
    expect(find.text('Show frame rate'), findsNothing);
    hear(118);
    rate.turn(false);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Show frame rate'));
    await tester.pumpAndSettle();
    expect(prefs.getBool('frameRate'), isTrue);
    expect(find.text('118 fps'), findsOneWidget);
    expect(find.byIcon(Icons.warning_amber_rounded), findsNothing);

    hear(41, late: true);
    await tester.pump();
    expect(find.text('41 fps'), findsOneWidget);
    expect(find.byIcon(Icons.warning_amber_rounded), findsOneWidget);

    // A still screen says so once and then draws nothing for the number.
    hear(1);
    await tester.pump();
    expect(find.text('Still'), findsOneWidget);
    hear(0);
    expect(tester.binding.hasScheduledFrame, isFalse);

    // Few frames that come late are lag, not a still screen.
    hear(3, late: true);
    await tester.pump();
    expect(find.text('3 fps'), findsOneWidget);
    expect(find.byIcon(Icons.warning_amber_rounded), findsOneWidget);

    // The number's own late redraw does not keep the screen drawing.
    hear(0);
    await tester.pump();
    hear(
      1,
      late: true,
      end: DateTime.now().add(const Duration(milliseconds: 500)),
    );
    expect(tester.binding.hasScheduledFrame, isFalse);
    hear(0);
    expect(tester.binding.hasScheduledFrame, isFalse);

    // A freeze after that redraw is lag, however few its frames.
    hear(0, late: true, end: DateTime.now().add(const Duration(minutes: 1)));
    await tester.pump();
    expect(find.text('0 fps'), findsOneWidget);
    expect(find.byIcon(Icons.warning_amber_rounded), findsOneWidget);

    rate.turn(false);
    await tester.pump();
    expect(find.textContaining('fps'), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });
}
