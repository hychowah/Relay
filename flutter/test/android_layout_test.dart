import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/android_full_screen.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/tab_search.dart';
import 'package:relay_flutter/workspace_style.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/fake_page.dart';
import 'support/fixture.dart';

void main() {
  void phone(WidgetTester tester) {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
  }

  testWidgets('with bars at the bottom the address bar sits under the page '
      'and the toolbar under it, and the progress line stays above both', (
    tester,
  ) async {
    final f = Fixture();
    await f.w.start();
    final browser = await f.w.openApp(f.w.apps[0]);
    phone(tester);
    await tester.pumpWidget(
      RelayApp(
        workspace: f.w,
        initialChatOpen: false,
        saveDraft: (_) async {},
        barsAtBottom: true,
      ),
    );
    await tester.pumpAndSettle();
    final page = tester.getRect(find.byKey(ValueKey('page-${browser.id}')));
    final address = tester.getRect(
      find.byWidgetPredicate(
        (w) =>
            w is TextField &&
            w.decoration?.hintText == 'Search or enter a web address',
      ),
    );
    final newTab = tester.getRect(find.byTooltip('New tab'));
    expect(page.top, 0);
    expect(address.top, greaterThanOrEqualTo(page.bottom));
    expect(newTab.top, greaterThan(address.bottom));
    expect(newTab.bottom, lessThanOrEqualTo(844));

    f.w.conversationId = 'conversation';
    f.runs = [
      {'id': 'run', 'status': 'running'},
    ];
    await f.w.refresh();
    await tester.pumpAndSettle();
    expect(
      tester.getRect(find.text('Stop')).bottom,
      lessThanOrEqualTo(page.bottom),
    );
    f.runs = [];
    await f.w.refresh();
    await tester.pumpAndSettle();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('the bottom toolbar\'s tab search list opens above it', (
    tester,
  ) async {
    final f = Fixture();
    await f.w.start();
    final browser = await f.w.openApp(f.w.apps[0]);
    phone(tester);
    await tester.pumpWidget(
      RelayApp(
        workspace: f.w,
        initialChatOpen: false,
        saveDraft: (_) async {},
        tabSearch: TabSearch(f.w.api, pause: const Duration(days: 1)),
        barsAtBottom: true,
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.byType(RelayMark));
    await tester.pumpAndSettle();
    tester.testTextInput.enterText(browser.title);
    await tester.pumpAndSettle();
    final result = find.descendant(
      of: find.byType(ListTile),
      matching: find.text(browser.title),
    );
    expect(
      tester.getRect(result).bottom,
      lessThan(tester.getRect(find.byTooltip('New tab')).top),
    );
    // The on-screen keyboard lifts the toolbar, and the list stays above it.
    const keyboard = 300.0;
    tester.view.viewInsets = const FakeViewPadding(bottom: keyboard);
    addTearDown(tester.view.resetViewInsets);
    await tester.pumpAndSettle();
    expect(
      tester.getRect(result).bottom,
      lessThan(tester.getRect(find.byTooltip('New tab')).top),
    );
    expect(
      tester.getRect(find.byTooltip('New tab')).bottom,
      lessThan(844 - keyboard),
    );
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('the back gesture closes chat, then goes back in the page, then '
      'leaves the app', (tester) async {
    final left = <String>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async {
        if (call.method == 'SystemNavigator.pop') left.add(call.method);
        return null;
      },
    );
    addTearDown(
      () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        null,
      ),
    );
    final f = Fixture();
    await f.w.start();
    final browser = await f.w.openApp(f.w.apps[0]);
    final page = browser.page! as FakePage;
    page.canGoBack = true;
    phone(tester);
    await tester.pumpWidget(
      RelayApp(workspace: f.w, saveDraft: (_) async {}, barsAtBottom: true),
    );
    await tester.pumpAndSettle();
    final panel = find.byKey(const ValueKey('conversation-panel'));
    expect(panel, findsOneWidget);

    Future<void> back() async {
      await tester.binding.handlePopRoute();
      await tester.pumpAndSettle();
    }

    await back();
    expect(panel, findsNothing);
    expect(page.actions, isEmpty);
    await back();
    expect(page.actions, ['back']);
    expect(left, isEmpty);
    page.canGoBack = false;
    page.changed(false);
    await tester.pumpAndSettle();
    await back();
    expect(page.actions, ['back']);
    expect(left, ['SystemNavigator.pop']);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('Full screen in the menu hides the status bar and is saved', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    final overlays = <Object?>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async {
        if (call.method == 'SystemChrome.setEnabledSystemUIOverlays') {
          overlays.add(call.arguments);
        }
        return null;
      },
    );
    addTearDown(
      () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        null,
      ),
    );
    final f = Fixture();
    await f.w.start();
    phone(tester);
    await tester.pumpWidget(
      RelayApp(
        workspace: f.w,
        saveDraft: (_) async {},
        fullScreen: FullScreen(prefs),
        barsAtBottom: true,
      ),
    );
    await tester.pumpAndSettle();
    const shown = ['SystemUiOverlay.top', 'SystemUiOverlay.bottom'];
    expect(overlays, [shown]);

    Future<void> turn() async {
      await tester.tap(find.byTooltip('Workspace menu'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Appearance'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Full screen'));
      await tester.pumpAndSettle();
    }

    await turn();
    expect(prefs.getBool('fullScreen'), isTrue);
    expect(overlays.last, ['SystemUiOverlay.bottom']);
    // It opens hidden on the next start.
    FullScreen(prefs);
    expect(overlays.last, ['SystemUiOverlay.bottom']);

    await turn();
    expect(prefs.getBool('fullScreen'), isFalse);
    expect(overlays.last, shown);
    await tester.pumpWidget(const SizedBox());
  });
}
