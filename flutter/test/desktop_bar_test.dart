import 'package:flutter/gestures.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/pages/browser_route.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/pages/page_surface.dart';
import 'package:relay_flutter/split_layout.dart';
import 'package:relay_flutter/tab_overflow.dart';
import 'package:relay_flutter/tab_pill.dart';
import 'package:relay_flutter/toolbar_search_list.dart';
import 'package:relay_flutter/workspace_tabs.dart';

import 'support/fake_page.dart';
import 'support/fixture.dart';
import 'support/toolbar_search.dart';

void main() {
  void windowWidth(WidgetTester tester, double width) {
    tester.view.physicalSize = Size(width, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
  }

  Finder inPill(Finder finder) =>
      find.descendant(of: find.byType(TabPill), matching: finder);
  Finder button(String tooltip) => find.ancestor(
    of: find.byTooltip(tooltip),
    matching: find.byType(IconButton),
  );
  bool enabled(WidgetTester tester, String tooltip) =>
      tester.widget<IconButton>(button(tooltip)).onPressed != null;

  testWidgets('the pill names the shown tab and keeps its place, and Back, '
      'Forward and Reload follow the page; an app tab has no Forward', (
    tester,
  ) async {
    final f = Fixture();
    await f.w.start();
    final room = await f.w.openApp(f.w.apps[1]);
    final browser = await f.w.openApp(f.w.apps[0]);
    final page = browser.page! as FakePage;
    windowWidth(tester, 1400);
    await tester.pumpWidget(RelayApp(workspace: f.w, saveDraft: (_) async {}));
    await tester.pumpAndSettle();
    expect(inPill(find.text(browser.title)), findsOneWidget);
    expect(inPill(find.text('example.com')), findsOneWidget);
    final pill = tester.getRect(find.byType(TabPill));
    Future<void> pageChanged() async {
      page.changed(false);
      await tester.pumpAndSettle();
    }

    expect(
      (
        enabled(tester, 'Back'),
        enabled(tester, 'Forward'),
        enabled(tester, 'Reload'),
      ),
      (false, false, true),
    );
    page.canGoBack = true;
    await pageChanged();
    expect(
      (enabled(tester, 'Back'), enabled(tester, 'Forward')),
      (true, false),
    );
    page.canGoForward = true;
    await pageChanged();
    for (final action in ['Back', 'Forward', 'Reload']) {
      await tester.tap(button(action));
    }
    expect(page.actions, ['back', 'forward', 'reload']);

    // An app tab has no site. Back follows the app, and Reload gives it a new
    // page.
    f.w.select(room);
    await tester.pumpAndSettle();
    expect(inPill(find.text(room.title)), findsOneWidget);
    expect(inPill(find.text('example.com')), findsNothing);
    expect(
      (
        enabled(tester, 'Back'),
        enabled(tester, 'Forward'),
        enabled(tester, 'Reload'),
      ),
      (false, false, true),
    );
    expect(tester.getRect(find.byType(TabPill)), pill);
    final old = room.page! as FakePage;
    old.canGoBack = true;
    old.changed(false);
    await tester.pumpAndSettle();
    expect(
      (enabled(tester, 'Back'), enabled(tester, 'Forward')),
      (true, false),
    );
    await tester.tap(button('Back'));
    expect(old.actions, ['back']);
    await tester.tap(button('Reload'));
    await tester.pumpAndSettle();
    expect(room.page, isNot(same(old)));
    expect(enabled(tester, 'Back'), isFalse);
    expect(page.actions, ['back', 'forward', 'reload']);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('the pill holds the page\'s actions: Highlight follows the '
      'selection, ad blocking shows, and a PDF zooms in a wide window', (
    tester,
  ) async {
    final f = Fixture();
    await f.w.start();
    await f.w.openApp(f.w.apps[1]);
    final tab = await f.w.openApp(f.w.apps[0]);
    tab.route = BrowserRoute.vpn;
    final pdf = tab.page! as FakePage;
    windowWidth(tester, 820);
    await tester.pumpWidget(RelayApp(workspace: f.w, saveDraft: (_) async {}));
    await tester.pumpAndSettle();
    expect(find.byTooltip('Zoom in'), findsNothing);
    expect(find.byTooltip('Download PDF'), findsNothing);
    final pill = tester.getRect(find.byType(TabPill));
    IconButton highlight() => tester.widget(
      inPill(find.widgetWithIcon(IconButton, Icons.border_color)),
    );
    pdf.selection = '';
    pdf.changed(false);
    await tester.pumpAndSettle();
    expect(highlight().onPressed, isNull);

    pdf.blocking = _Blocking();
    pdf.pdf = true;
    pdf.changed(false);
    await tester.pumpAndSettle();
    const shield =
        'Ad blocking on for example.com: 3 blocked. Press to turn off.';
    expect(inPill(find.byTooltip(shield)), findsOneWidget);
    for (final zoom in ['Zoom out', 'Zoom in', 'Fit to width']) {
      await tester.tap(inPill(find.byTooltip(zoom)));
    }
    await tester.tap(inPill(find.byTooltip('Download PDF')));
    expect(pdf.actions, ['zoomOut', 'zoomIn', 'zoomFit', 'downloadPdf']);
    expect(highlight().onPressed, isNull);

    // Over one of them only that button's tooltip shows, not the pill's.
    final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
    addTearDown(mouse.removePointer);
    await mouse.addPointer(location: Offset.zero);
    await mouse.moveTo(tester.getCenter(inPill(find.byTooltip(shield))));
    await tester.pump(const Duration(seconds: 2));
    expect(find.text(shield), findsOneWidget);
    expect(find.text(pdf.url), findsNothing);
    await mouse.moveTo(Offset.zero);
    await tester.pumpAndSettle();

    pdf.selection = 'selected passage';
    pdf.changed(true);
    await tester.pumpAndSettle();
    highlight().onPressed!();
    expect(pdf.actions.last, 'highlight');

    // The PDF controls leave room for the site without moving the tab strip.
    expect(tester.getRect(find.byType(TabPill)), pill);
    expect(inPill(find.byType(VpnTag)), findsOneWidget);
    expect(
      tester.getSize(inPill(find.text('example.com'))).width,
      greaterThan(30),
    );

    // A narrow window leaves the zoom to a pinch.
    tester.view.physicalSize = const Size(800, 800);
    await tester.pumpAndSettle();
    expect(find.byTooltip('Zoom in'), findsNothing);
    expect(inPill(find.byTooltip('Download PDF')), findsOneWidget);
    expect(inPill(find.byTooltip(shield)), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

  testWidgets('the VPN switch in the pill turns the tab through the VPN and '
      'back, and a local tab has none', (tester) async {
    final f = Fixture();
    await f.w.start();
    final tab = await f.w.openApp(f.w.apps[0]);
    await tester.pumpWidget(RelayApp(workspace: f.w, saveDraft: (_) async {}));
    await tester.pumpAndSettle();
    expect(find.byType(VpnTag), findsNothing);
    await tester.tap(inPill(find.byIcon(Icons.vpn_lock_outlined)));
    await tester.pumpAndSettle();
    expect(tab.vpn, isTrue);
    await tester.tap(inPill(find.byType(VpnTag)));
    await tester.pumpAndSettle();
    expect(tab.vpn, isFalse);
    expect(find.byType(VpnTag), findsNothing);

    tab.route = BrowserRoute.local;
    f.w.changed();
    await tester.pumpAndSettle();
    expect(find.byIcon(Icons.vpn_lock_outlined), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'a Browser tab that could not load again keeps its site in the pill, '
    'whose click opens its address in the search in the pill\'s place, and '
    'an address typed there records the page it opens as typed',
    (tester) async {
      windowWidth(tester, 1400);
      final f = Fixture()..historyPages = [];
      await f.w.start();
      final browser = await f.w.openApp(f.w.apps[0]);
      await f.w.openApp(f.w.apps[1]);
      await tester.pumpWidget(
        RelayApp(workspace: f.w, saveDraft: (_) async {}),
      );
      f.w.unload(browser);
      await tester.pump();
      expect(browser.page, isNull);

      // Offline just after waking, its reload fails and it stays unloaded.
      FakePage.navigateError = StateError('No network');
      addTearDown(() => FakePage.navigateError = null);
      f.w.select(browser);
      await tester.pumpAndSettle();
      expect(
        (browser.page, browser.unloaded?.url),
        (null, 'https://example.com/desk'),
      );
      final pill = tester.getRect(find.byType(TabPill));
      await tester.tap(inPill(find.text('example.com')));
      await tester.pumpAndSettle();
      final field = tester.widget<TextField>(toolbarField).controller!;
      expect(field.text, 'https://example.com/desk');
      expect(field.selection.end - field.selection.start, field.text.length);
      final open = tester.getRect(toolbarField);
      expect((open.left, open.right), (pill.left, pill.right));

      FakePage.navigateError = null;
      await tester.enterText(toolbarField, 'example.org');
      await tester.testTextInput.receiveAction(TextInputAction.done);
      await tester.pumpAndSettle();
      expect((browser.page! as FakePage).navigated, ['example.org']);
      expect(f.history.where((call) => call.startsWith('POST')), [
        'POST /api/browser-history/typed {"url":"https://example.org"}',
      ]);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('in a split the bar acts on the selected pane, and no pane has '
      'a bar of its own', (tester) async {
    final f = Fixture();
    await f.w.start();
    final room = await f.w.openApp(f.w.apps[1]);
    final browser = await f.w.openApp(f.w.apps[0]);
    f.w.dropInSplit(room, browser, SplitSide.left);
    f.w.select(room);
    windowWidth(tester, 1400);
    await tester.pumpWidget(RelayApp(workspace: f.w, saveDraft: (_) async {}));
    await tester.pumpAndSettle();
    expect(find.byKey(ValueKey('bar-${browser.id}')), findsNothing);
    expect(inPill(find.text(room.title)), findsOneWidget);
    expect(enabled(tester, 'Back'), isFalse);

    await tester.tapAt(
      tester.getCenter(find.byKey(ValueKey('page-${browser.id}'))),
    );
    await tester.pumpAndSettle();
    expect(inPill(find.text(browser.title)), findsOneWidget);
    await tester.tap(button('Reload'));
    expect((browser.page! as FakePage).actions, ['reload']);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('an open search keeps its text, list and keyboard as the window '
      'narrows past the tab strip and widens again', (tester) async {
    final f = Fixture();
    await f.w.start();
    await f.w.openApp(f.w.apps[1]);
    await f.w.openApp(f.w.apps[0]);
    windowWidth(tester, 1400);
    await tester.pumpWidget(RelayApp(workspace: f.w, saveDraft: (_) async {}));
    await tester.pumpAndSettle();
    await openToolbarSearch(tester);
    await tester.enterText(toolbarField, 'Room');
    await tester.pumpAndSettle();
    var typed = 'Room';
    for (final width in [720.0, 1400.0]) {
      tester.view.physicalSize = Size(width, 800);
      await tester.pumpAndSettle();
      expect(find.byType(ToolbarSearchList), findsOneWidget);
      // Typing goes on in the same field.
      typed += ' l';
      tester.testTextInput.enterText(typed);
      await tester.pumpAndSettle();
      expect(tester.widget<TextField>(toolbarField).controller!.text, typed);
    }
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a narrow window shows the tab count in place of the strip, '
      'whose list shows and closes tabs', (tester) async {
    final f = Fixture();
    await f.w.start();
    final room = await f.w.openApp(f.w.apps[1]);
    final browser = await f.w.openApp(f.w.apps[0]);
    windowWidth(tester, 720);
    await tester.pumpWidget(RelayApp(workspace: f.w, saveDraft: (_) async {}));
    await tester.pumpAndSettle();
    expect(find.byType(WorkspaceTabs), findsNothing);
    expect(
      find.descendant(of: find.byType(TabCount), matching: find.text('2')),
      findsOneWidget,
    );

    await tester.tap(find.byTooltip('Tabs'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(MenuItemButton, room.title));
    await tester.pumpAndSettle();
    expect(f.w.active, room);

    await tester.tap(find.byTooltip('Tabs'));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Close ${browser.title}'));
    await tester.pumpAndSettle();
    expect(f.w.tabs, [room]);

    tester.view.physicalSize = const Size(820, 800);
    await tester.pumpAndSettle();
    expect(find.byType(WorkspaceTabs), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });
}

/// A page's ad blocking, on for its site with three loads blocked.
class _Blocking implements PageBlocking {
  @override
  String? get site => 'example.com';
  @override
  bool get on => true;
  @override
  int get blocked => 3;
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}
