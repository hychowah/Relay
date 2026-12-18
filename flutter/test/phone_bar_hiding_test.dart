import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/phone_bar.dart';
import 'package:relay_flutter/phone_bar_hiding.dart';
import 'package:relay_flutter/tab_pill.dart';
import 'package:relay_flutter/toolbar_search_input.dart';

import 'support/fake_page.dart';
import 'support/fixture.dart';

void main() {
  testWidgets('the phone bar slides away as the page scrolls down and comes '
      'back on a scroll up, at the top, with the search and on another tab', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final f = Fixture();
    await f.w.start();
    await tester.pumpWidget(
      RelayApp(
        workspace: f.w,
        initialChatOpen: false,
        saveDraft: (_) async {},
        phoneBar: PhoneBarHiding(),
      ),
    );
    final browser = await f.w.openApp(f.w.apps[0]);
    await tester.pumpAndSettle();
    final page = browser.page! as FakePage;
    double pageBottom() =>
        tester.getRect(find.byKey(ValueKey('page-${browser.id}'))).bottom;
    Future<void> scroll(double y) async {
      page.scrolled!(y);
      await tester.pumpAndSettle();
    }

    final withBar = pageBottom();
    expect(withBar, lessThanOrEqualTo(844 - PhoneBar.height));

    // A small scroll down keeps the bar; a longer one hides it, and the
    // page takes its place.
    await scroll(40);
    expect(pageBottom(), withBar);
    await scroll(200);
    expect(pageBottom(), 844);
    expect(find.byType(TabPill).hitTestable(), findsNothing);
    // A page at its end moves up by the bar's height as it grows, which is
    // not the user scrolling up.
    await scroll(200 - PhoneBar.height);
    expect(pageBottom(), 844);
    // A scroll up brings it back, counted from the furthest point down.
    await scroll(400);
    await scroll(250);
    expect(pageBottom(), withBar);
    await scroll(600);
    expect(pageBottom(), 844);
    await scroll(0);
    expect(pageBottom(), withBar);

    // The open search keeps the bar out whatever the page does, and the bar
    // stays once it closes, until the page next scrolls down.
    await tester.tap(find.byTooltip(toolbarSearchHint));
    await tester.pumpAndSettle();
    await scroll(500);
    expect(pageBottom(), withBar);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(find.byType(TabPill), findsOneWidget);
    expect(pageBottom(), withBar);
    await scroll(700);
    expect(pageBottom(), 844);

    // Another tab brings the bar out, and only the shown page is listened to.
    final room = await f.w.openApp(f.w.apps[1]);
    await tester.pumpAndSettle();
    expect(page.scrolled, isNull);
    expect((room.page! as FakePage).scrolled, isNotNull);
    expect(find.byType(TabPill).hitTestable(), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('chat alone, with no page to scroll back up, brings the bar '
      'out', (tester) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final f = Fixture();
    await f.w.start();
    await tester.pumpWidget(
      RelayApp(
        workspace: f.w,
        initialChatOpen: false,
        saveDraft: (_) async {},
        phoneBar: PhoneBarHiding(),
      ),
    );
    final browser = await f.w.openApp(f.w.apps[0]);
    await tester.pumpAndSettle();
    final page = browser.page! as FakePage;
    final pill = find.byType(TabPill).hitTestable();

    // The page above the chat sheet scrolls the bar away.
    await tester.tap(find.byTooltip('Toggle chat'));
    await tester.pumpAndSettle();
    for (final y in [100.0, 400.0]) {
      page.scrolled!(y);
      await tester.pumpAndSettle();
    }
    expect(pill, findsNothing);

    await tester.tap(find.byTooltip('Conversation options'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Expand conversation'));
    await tester.pumpAndSettle();
    expect(f.w.pageShown, isFalse);
    expect(pill, findsOneWidget);
    expect(page.scrolled, isNull);
    await tester.pumpWidget(const SizedBox());
  });
}
