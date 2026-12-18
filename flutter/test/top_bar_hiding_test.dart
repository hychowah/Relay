import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/browser_bar.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/tab_keys.dart';
import 'package:relay_flutter/top_bar_hiding.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/fixture.dart';
import 'support/toolbar_search.dart';

void main() {
  testWidgets('Hide top bar slides the toolbar and Browser bar away, the top '
      'edge brings them back, and Ctrl+Shift+B turns it off', (tester) async {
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
    double toolbar() => tester.getSize(find.byType(TopBar)).height;
    // How much of the Browser bar shows.
    double browserBar() => tester
        .getSize(
          find.ancestor(
            of: find.byType(BrowserBar),
            matching: find.byType(SlideOut),
          ),
        )
        .height;
    expect(toolbar(), 48);
    expect(browserBar(), BrowserBar.height);

    await tester.tap(find.byTooltip('Workspace menu'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Appearance'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Hide top bar'));
    await tester.pumpAndSettle();
    expect(prefs.getBool('hideTopBar'), isTrue);
    expect(toolbar(), TopBar.edge);
    expect(browserBar(), 0);

    // The pointer at the top edge brings both out; leaving them puts them
    // away a moment later.
    final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
    addTearDown(mouse.removePointer);
    await mouse.addPointer(location: const Offset(700, 400));
    await mouse.moveTo(const Offset(700, 1));
    await tester.pumpAndSettle();
    expect(toolbar(), 48);
    expect(browserBar(), BrowserBar.height);
    await mouse.moveTo(const Offset(700, 400));
    await tester.pump(const Duration(milliseconds: 500));
    await tester.pumpAndSettle();
    expect(toolbar(), TopBar.edge);

    // The workspace menu keeps them out while it is open, and lets them go
    // once it closes.
    await mouse.moveTo(const Offset(700, 1));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Workspace menu'));
    await tester.pumpAndSettle();
    await mouse.moveTo(const Offset(700, 400));
    await tester.pump(const Duration(milliseconds: 500));
    await tester.pumpAndSettle();
    expect(toolbar(), 48);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pump(const Duration(milliseconds: 500));
    await tester.pumpAndSettle();
    expect(toolbar(), TopBar.edge);

    // The toolbar's search opening, as for a Browser tab opened from the new
    // tab page, brings the bars out while it stays open.
    await pressCommand(tester, LogicalKeyboardKey.keyL);
    expect(toolbarField, findsOneWidget);
    expect(browserBar(), BrowserBar.height);
    await tester.pump(const Duration(milliseconds: 500));
    await tester.pumpAndSettle();
    expect(browserBar(), BrowserBar.height);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(browserBar(), 0);

    // A Browser bar that goes away under the pointer, as when an app tab is
    // chosen, lets the bars go too.
    await mouse.moveTo(const Offset(700, 1));
    await tester.pumpAndSettle();
    await mouse.moveTo(tester.getCenter(find.byTooltip('Reload')));
    await tester.pumpAndSettle();
    await f.w.openApp(f.w.apps[1]);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    await tester.pumpAndSettle();
    expect(toolbar(), TopBar.edge);

    await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
    await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.keyB);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);
    await tester.pumpAndSettle();
    expect(prefs.getBool('hideTopBar'), isFalse);
    expect(toolbar(), 48);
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
