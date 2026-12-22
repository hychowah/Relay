import 'dart:async';
import 'dart:ui' as ui;

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/phone_bar.dart';
import 'package:relay_flutter/toolbar_search_input.dart';
import 'package:relay_flutter/workspace.dart';

import 'support/fake_page.dart';
import 'support/fixture.dart';
import 'support/phone.dart';

void main() {
  testWidgets('holding the pill fills it and reloads the Browser page, whose '
      'line and pill follow the load; sliding off cancels', (tester) async {
    final f = await shown(tester);
    final browser = await f.w.openApp(f.w.apps[0]);
    await tester.pumpAndSettle();
    final page = browser.page as FakePage;
    final pill = find.byTooltip(toolbarSearchHint);
    final line = find.descendant(
      of: find.byType(PhoneBar),
      matching: find.byType(LinearProgressIndicator),
    );

    // The fill shows only after a moment, and sliding off ends it.
    final press = await tester.startGesture(tester.getCenter(pill));
    await tester.pump(const Duration(milliseconds: 100));
    expect(find.text('Hold to reload'), findsNothing);
    await tester.pump(const Duration(milliseconds: 200));
    expect(find.text('Hold to reload'), findsOneWidget);
    await press.moveBy(const Offset(0, -40));
    await tester.pump();
    await press.up();
    await tester.pumpAndSettle();
    expect(find.text('Hold to reload'), findsNothing);
    expect(page.actions, isEmpty);
    expect(find.byType(ToolbarSearchInput), findsNothing);

    await tester.longPress(pill);
    await tester.pump();
    expect(page.actions, ['reload']);
    expect(find.text('Reloading · example.com'), findsOneWidget);
    expect(tester.widget<LinearProgressIndicator>(line).value, isNull);
    page.loadProgress.value = 0;
    await tester.pump();
    page.loadProgress.value = .4;
    await tester.pump();
    expect(tester.widget<LinearProgressIndicator>(line).value, .4);
    page.loadProgress.value = null;
    await tester.pumpAndSettle();
    expect(find.text('example.com'), findsOneWidget);
    expect(line, findsNothing);

    // A reload whose load never starts stops showing after a while.
    await tester.longPress(pill);
    await tester.pump();
    expect(find.text('Reloading · example.com'), findsOneWidget);
    await tester.pump(const Duration(seconds: 10));
    await tester.pumpAndSettle();
    expect(find.text('example.com'), findsOneWidget);

    // A reload that fails, such as offline, says so until the next load;
    // the finish that follows a failure changes nothing.
    await tester.longPress(pill);
    await tester.pump();
    page.startLoad();
    page.endLoad(failed: true);
    page.endLoad();
    await tester.pumpAndSettle();
    expect(find.text("Didn't reload"), findsOneWidget);
    expect(line, findsNothing);
    page.startLoad();
    await tester.pump();
    expect(find.text("Didn't reload"), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets("holding an app tab's pill covers its page with a faded picture "
      'of it until its view is back', (tester) async {
    final f = await shown(tester);
    final room = await f.w.openApp(f.w.apps[1]);
    await tester.pumpAndSettle();
    final old = room.page as FakePage;
    old.frame = await tester.runAsync(() async {
      final recorder = ui.PictureRecorder();
      Canvas(recorder).drawColor(Colors.blue, BlendMode.src);
      final image = await recorder.endRecording().toImage(40, 80);
      final png = await image.toByteData(format: ui.ImageByteFormat.png);
      image.dispose();
      return png!.buffer.asUint8List();
    });
    final view = f.holdView = Completer();
    await tester.longPress(find.byTooltip(toolbarSearchHint));
    await tester.pump();
    final cover = find.byKey(ValueKey('reload-${room.id}'));
    expect(
      find.descendant(of: cover, matching: find.byType(Image)),
      findsOneWidget,
    );
    expect(find.byKey(ValueKey('loading-${room.id}')), findsNothing);
    expect(find.text('Reloading…'), findsOneWidget);
    expect(old.disposed, isTrue);

    view.complete();
    await tester.pumpAndSettle();
    expect(cover, findsNothing);
    expect(find.text('Reloading…'), findsNothing);
    expect((room.page as FakePage).lastCommand!['intent']['state'], {
      'zone': 'work',
    });
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets("a failed reload says so on the pill, and the page's Try again "
      'loads it', (tester) async {
    final f = await shown(tester);
    final reading = await f.w.openApp(f.w.apps[0]);
    await f.w.openApp(f.w.apps[1]);
    f.w.unload(reading);
    FakePage.navigateError = StateError('No network');
    addTearDown(() => FakePage.navigateError = null);
    f.w.select(reading);
    await tester.pumpAndSettle();
    expect(find.text("Didn't reload"), findsOneWidget);
    expect(find.textContaining('No network'), findsOneWidget);
    expect(find.textContaining(reloadRetryHint), findsNothing);

    FakePage.navigateError = null;
    await tester.tap(find.text('Try again'));
    await tester.pumpAndSettle();
    expect((reading.page as FakePage).navigated, [
      'restore https://example.com/desk',
    ]);
    expect(find.text("Didn't reload"), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets("an app whose first load fails offers Try again, and the pill's "
      'hold loads it too', (tester) async {
    final f = await shown(tester);
    f.appDown = true;
    await expectLater(f.w.openApp(f.w.apps[1]), throwsA(anything));
    await tester.pumpAndSettle();
    expect(find.text('App is down.'), findsOneWidget);
    expect(find.text("Didn't reload"), findsOneWidget);

    // Still down: the tab keeps its way back.
    await tester.tap(find.text('Try again'));
    await tester.pumpAndSettle();
    expect(find.textContaining('App is down.'), findsOneWidget);
    expect(find.text('Try again'), findsOneWidget);

    f.appDown = false;
    await tester.longPress(find.byTooltip(toolbarSearchHint));
    await tester.pumpAndSettle();
    expect(find.text('View Room layout'), findsOneWidget);
    expect(find.text('Try again'), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('an app page that never got ready offers Try again', (
    tester,
  ) async {
    final f = await shown(tester);
    f.holdPages = Completer<void>();
    final opening = expectLater(
      f.w.openApp(f.w.apps[1]),
      throwsA(isA<TimeoutException>()),
    );
    await tester.pump();
    await tester.pump(const Duration(seconds: 21));
    await opening;
    await tester.pump();
    f.holdPages = null;
    await tester.tap(find.text('Try again'));
    await tester.pumpAndSettle();
    expect(find.text('View Room layout'), findsOneWidget);
    expect(find.text('Try again'), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a cited source whose app view fails keeps its evidence and '
      'offers Try again', (tester) async {
    final f = await shown(tester);
    f.appDown = true;
    final tab = await f.w.openSource(deskReport);
    await tester.pump();
    expect(find.textContaining('Its app view could not open'), findsOneWidget);
    f.appDown = false;
    await tester.tap(find.text('Try again'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Its app view could not open'), findsNothing);
    expect(tab.page, isNotNull);
    expect(tab.report?['source'], deskReport);
    await tester.pumpWidget(const SizedBox());
  });
}
