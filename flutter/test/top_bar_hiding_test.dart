import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/desktop_bar.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/tab_keys.dart';
import 'package:relay_flutter/top_bar_hiding.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/fixture.dart';
import 'support/toolbar_search.dart';

void main() {
  testWidgets('Hide top bar slides the bar away, the top edge brings it '
      'back, and Ctrl+Shift+B turns it off', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    final f = Fixture();
    await f.w.start();
    final keys = TabKeys(f.w, prefs);
    await f.w.openApp(f.w.apps[0]);
    tester.view.physicalSize = const Size(1400, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(
      RelayApp(
        workspace: f.w,
        saveDraft: (_) async {},
        topBar: TopBarHiding(prefs),
        tabKeys: keys,
      ),
    );
    await tester.pumpAndSettle();
    double bar() => tester.getSize(find.byType(TopBar)).height;
    expect(bar(), DesktopBar.height);

    await tester.tap(find.byTooltip('Workspace menu'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Appearance'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Hide top bar'));
    await tester.pumpAndSettle();
    expect(prefs.getBool('hideTopBar'), isTrue);
    expect(bar(), TopBar.edge);

    // The pointer at the top edge brings it out; leaving it puts it away a
    // moment later.
    final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
    addTearDown(mouse.removePointer);
    await mouse.addPointer(location: const Offset(700, 400));
    await mouse.moveTo(const Offset(700, 1));
    await tester.pumpAndSettle();
    expect(bar(), DesktopBar.height);
    await mouse.moveTo(const Offset(700, 400));
    await tester.pump(const Duration(milliseconds: 500));
    await tester.pumpAndSettle();
    expect(bar(), TopBar.edge);

    // The workspace menu keeps it out while it is open, and lets it go once
    // it closes.
    await mouse.moveTo(const Offset(700, 1));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Workspace menu'));
    await tester.pumpAndSettle();
    await mouse.moveTo(const Offset(700, 400));
    await tester.pump(const Duration(milliseconds: 500));
    await tester.pumpAndSettle();
    expect(bar(), DesktopBar.height);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pump(const Duration(milliseconds: 500));
    await tester.pumpAndSettle();
    expect(bar(), TopBar.edge);

    // So does the tab list of a window too narrow for the tab strip, and the
    // list closing as the window widens lets it go.
    tester.view.physicalSize = const Size(720, 800);
    Future<void> openTabList() async {
      await mouse.moveTo(const Offset(360, 1));
      await tester.pumpAndSettle();
      await tester.tap(find.byTooltip('Tabs'));
      await tester.pumpAndSettle();
      await mouse.moveTo(const Offset(360, 400));
      await tester.pump(const Duration(milliseconds: 500));
      await tester.pumpAndSettle();
      expect(bar(), DesktopBar.height);
    }

    await openTabList();
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pump(const Duration(milliseconds: 500));
    await tester.pumpAndSettle();
    expect(bar(), TopBar.edge);
    await openTabList();
    tester.view.physicalSize = const Size(1400, 800);
    await tester.pump(const Duration(milliseconds: 500));
    await tester.pumpAndSettle();
    expect(bar(), TopBar.edge);

    // The toolbar's search opening, as for a Browser tab opened from the new
    // tab page, brings the bar out while it stays open.
    await pressCommand(tester, LogicalKeyboardKey.keyL);
    expect(toolbarField, findsOneWidget);
    expect(bar(), DesktopBar.height);
    await tester.pump(const Duration(milliseconds: 500));
    await tester.pumpAndSettle();
    expect(bar(), DesktopBar.height);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(bar(), TopBar.edge);

    await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
    await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.keyB);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);
    await tester.pumpAndSettle();
    expect(prefs.getBool('hideTopBar'), isFalse);
    expect(bar(), DesktopBar.height);
    // A tab's number key still works beside it, and turns nothing.
    await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.digit1);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);
    await tester.pumpAndSettle();
    expect(keys.numberOf(f.w.active!), 1);
    expect(prefs.getBool('hideTopBar'), isFalse);
    await tester.pumpWidget(const SizedBox());
  });
}
