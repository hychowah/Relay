import 'package:material_ui/material_ui.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/browser_bar.dart';
import 'package:relay_flutter/browser_route.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/split_layout.dart';

import 'support/fake_page.dart';
import 'support/fixture.dart';
import 'support/toolbar_search.dart';

void main() {
  testWidgets('a Browser tab highlights selected text, and zooms a PDF', (
    tester,
  ) async {
    final f = Fixture();
    await f.w.start();
    final pdf = (await f.w.openApp(f.w.apps[0])).page! as FakePage;
    tester.view.physicalSize = const Size(1400, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(RelayApp(workspace: f.w, saveDraft: (_) async {}));
    await tester.pumpAndSettle();
    expect(find.byTooltip('Zoom in'), findsNothing);
    // With nothing selected there is nothing to highlight.
    IconButton highlight() =>
        tester.widget(find.widgetWithIcon(IconButton, Icons.border_color));
    pdf.selection = '';
    pdf.changed(false);
    await tester.pumpAndSettle();
    expect(highlight().onPressed, isNull);

    pdf.pdf = true;
    pdf.changed(false);
    await tester.pumpAndSettle();
    for (final button in ['Zoom out', 'Zoom in', 'Fit to width']) {
      await tester.tap(find.byTooltip(button));
    }
    expect(pdf.actions, ['zoomOut', 'zoomIn', 'zoomFit']);
    expect(highlight().onPressed, isNull);

    pdf.selection = 'selected passage';
    pdf.changed(true);
    await tester.pumpAndSettle();
    highlight().onPressed!();
    expect(pdf.actions.last, 'highlight');
    await tester.pumpWidget(const SizedBox());
  });
  testWidgets('a local tab has no VPN switch', (tester) async {
    final f = Fixture();
    await f.w.start();
    final tab = await f.w.openApp(f.w.apps[0]);
    await tester.pumpWidget(RelayApp(workspace: f.w, saveDraft: (_) async {}));
    await tester.pumpAndSettle();
    expect(find.byIcon(Icons.vpn_lock_outlined), findsOneWidget);
    tab.route = BrowserRoute.local;
    f.w.changed();
    await tester.pumpAndSettle();
    expect(find.byIcon(Icons.vpn_lock_outlined), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('Back, Forward and Highlight follow the page', (tester) async {
    final f = Fixture();
    await f.w.start();
    final page = (await f.w.openApp(f.w.apps[0])).page! as FakePage;
    tester.view.physicalSize = const Size(1400, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(RelayApp(workspace: f.w, saveDraft: (_) async {}));
    await tester.pumpAndSettle();
    Finder button(String tooltip) => find.ancestor(
      of: find.byTooltip(tooltip),
      matching: find.byType(IconButton),
    );
    bool enabled(String tooltip) =>
        tester.widget<IconButton>(button(tooltip)).onPressed != null;
    Future<void> pageChanged() async {
      page.changed(false);
      await tester.pumpAndSettle();
    }

    expect((enabled('Back'), enabled('Forward')), (false, false));
    page.canGoBack = true;
    await pageChanged();
    expect((enabled('Back'), enabled('Forward')), (true, false));
    page.canGoForward = true;
    await pageChanged();
    for (final action in ['Back', 'Forward', 'Reload']) {
      await tester.tap(button(action));
    }
    expect(page.actions, ['back', 'forward', 'reload']);

    page.selection = '';
    await pageChanged();
    expect(button('Select text on the page to highlight it'), findsOneWidget);
    page.selection = 'selected passage';
    await pageChanged();
    expect(button('Highlight the selected text'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'a Browser tab that could not load again shows its address, which a '
    'click opens in the toolbar search, and an address typed there records '
    'the page it opens as typed',
    (tester) async {
      tester.view.physicalSize = const Size(1400, 800);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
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
      await tester.tap(
        find.descendant(
          of: find.byType(BrowserBar),
          matching: find.text('https://example.com/desk'),
        ),
      );
      await tester.pumpAndSettle();
      expect(
        tester.widget<TextField>(toolbarField).controller!.text,
        'https://example.com/desk',
      );

      FakePage.navigateError = null;
      await tester.enterText(toolbarField, 'example.org');
      await tester.testTextInput.receiveAction(TextInputAction.done);
      await tester.pumpAndSettle();
      expect((browser.page! as FakePage).navigated, ['example.org']);
      expect(f.history.where((call) => call.startsWith('POST')), [
        'POST /api/browser-history/typed {"url":"https://example.com/desk"}',
      ]);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'an unselected split pane whose Browser tab could not load again shows '
    'its address',
    (tester) async {
      tester.view.physicalSize = const Size(1400, 800);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final f = Fixture();
      await f.w.start();
      final browser = await f.w.openApp(f.w.apps[0]);
      final room = await f.w.openApp(f.w.apps[1]);
      await tester.pumpWidget(
        RelayApp(workspace: f.w, saveDraft: (_) async {}),
      );
      f.w.unload(browser);
      await tester.pump();
      expect(browser.page, isNull);

      // Shown beside the selected room, its reload fails.
      FakePage.navigateError = StateError('No network');
      addTearDown(() => FakePage.navigateError = null);
      f.w.dropInSplit(room, browser, SplitSide.left);
      await tester.pumpAndSettle();
      expect(
        (f.w.active, browser.page, browser.unloaded?.url),
        (room, null, 'https://example.com/desk'),
      );
      expect(
        find.descendant(
          of: find.byKey(ValueKey('bar-${browser.id}')),
          matching: find.text('https://example.com/desk'),
        ),
        findsOneWidget,
      );
      await tester.pumpWidget(const SizedBox());
    },
  );
}
