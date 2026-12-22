import 'package:material_ui/material_ui.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/desktop_bar.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/split_layout.dart';
import 'package:relay_flutter/tab_key_feedback.dart';
import 'package:relay_flutter/tab_keys.dart';
import 'package:relay_flutter/tab_overflow.dart';
import 'package:relay_flutter/tab_search.dart';
import 'package:relay_flutter/tab_search_box.dart';
import 'package:relay_flutter/workspace_style.dart';
import 'package:relay_flutter/workspace_tabs.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/fake_page.dart';
import 'support/fixture.dart';
import 'support/toolbar_search.dart';

void main() {
  testWidgets(
    'a fullscreen video takes the whole screen alone and its pane in split',
    (tester) async {
      final f = Fixture();
      await f.w.start();
      final room = await f.w.openApp(f.w.apps[1]);
      final browser = await f.w.openApp(f.w.apps[0]);
      final video = browser.page! as FakePage;
      tester.view.physicalSize = const Size(1400, 800);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await tester.pumpWidget(
        RelayApp(
          workspace: f.w,
          initialDraft: 'Keep this draft',
          saveDraft: (_) async {},
        ),
      );
      await tester.pumpAndSettle();
      final view = find.byKey(ValueKey('page-${browser.id}'));
      final element = tester.element(view);
      final alone = tester.getRect(view);
      final menu = find.byTooltip('Workspace menu');
      final bar = find.byType(DesktopBar);
      final chat = find.text('Keep this draft');
      Future<void> pageFullScreen(bool on) async {
        video.fullScreen = on;
        video.changed(false);
        await tester.pumpAndSettle();
      }

      await pageFullScreen(true);
      expect(tester.getRect(view), const Rect.fromLTWH(0, 0, 1400, 800));
      expect(video.screenFills, [true]);
      expect(menu, findsNothing);
      expect(bar, findsNothing);
      // Chat stays built, with its draft, but hidden.
      expect(chat, findsNothing);
      expect(find.text('Keep this draft', skipOffstage: false), findsOneWidget);
      expect(tester.element(view), same(element));

      // Escape in the page ends its fullscreen.
      await pageFullScreen(false);
      expect(tester.getRect(view), alone);
      expect(video.screenFills, [true, false]);
      expect(menu, findsOneWidget);
      expect(chat, findsOneWidget);

      // Another tab taking the screen ends the page's fullscreen.
      await pageFullScreen(true);
      f.w.select(room);
      await tester.pumpAndSettle();
      expect(video.screenFills, [true, false, true, false]);
      expect(video.fullScreen, isFalse);
      expect(menu, findsOneWidget);

      // In split view the video fills only its own pane, where its title row
      // was.
      f.w.dropInSplit(browser, room, SplitSide.right);
      await tester.pumpAndSettle();
      final pane = tester.getRect(view);
      final beside = tester.getRect(find.byKey(ValueKey('title-${room.id}')));
      await pageFullScreen(true);
      expect(
        tester.getRect(view),
        Rect.fromLTRB(pane.left, beside.top, pane.right, pane.bottom),
      );
      expect(video.screenFills, [true, false, true, false]);
      expect(menu, findsOneWidget);
      expect(chat, findsOneWidget);
      await pageFullScreen(false);
      expect(tester.getRect(view), pane);
      await tester.pumpWidget(const SizedBox());
    },
  );
  testWidgets(
    'Ctrl+T, or Cmd+T on the Mac, opens one new tab, even held down; a '
    'dialog keeps the key',
    (tester) async {
      final f = Fixture();
      await f.w.start();
      await tester.pumpWidget(
        RelayApp(workspace: f.w, saveDraft: (_) async {}),
      );
      await tester.pumpAndSettle();
      final modifier = defaultTargetPlatform == TargetPlatform.macOS
          ? LogicalKeyboardKey.metaLeft
          : LogicalKeyboardKey.controlLeft;
      Future<void> press({bool hold = false}) async {
        await tester.sendKeyDownEvent(modifier);
        await tester.sendKeyDownEvent(LogicalKeyboardKey.keyT);
        if (hold) await tester.sendKeyRepeatEvent(LogicalKeyboardKey.keyT);
        await tester.sendKeyUpEvent(LogicalKeyboardKey.keyT);
        await tester.sendKeyUpEvent(modifier);
        await tester.pumpAndSettle();
      }

      final before = f.w.tabs.length;
      await press(hold: true);
      expect(f.w.tabs.length, before + 1);
      expect(f.w.active, f.w.tabs.last);

      showDialog<void>(
        context: tester.element(find.byType(DesktopBar)),
        builder: (_) => const AlertDialog(content: Text('Over the tabs')),
      );
      await tester.pumpAndSettle();
      await press();
      expect(f.w.tabs.length, before + 1);
      await tester.pumpWidget(const SizedBox());
    },
    variant: const TargetPlatformVariant({
      TargetPlatform.android,
      TargetPlatform.macOS,
    }),
  );
  testWidgets(
    'Ctrl+`, or Cmd+` on the Mac, shows the tab shown before; a dialog keeps '
    'the key',
    (tester) async {
      final f = Fixture();
      await f.w.start();
      final room = await f.w.openApp(f.w.apps[1]);
      await tester.pumpWidget(
        RelayApp(workspace: f.w, saveDraft: (_) async {}),
      );
      await tester.pumpAndSettle();
      final research = await f.w.openApp(f.w.apps[2]);
      await tester.pumpAndSettle();
      final modifier = defaultTargetPlatform == TargetPlatform.macOS
          ? LogicalKeyboardKey.metaLeft
          : LogicalKeyboardKey.controlLeft;
      Future<void> press() async {
        await tester.sendKeyDownEvent(modifier);
        await tester.sendKeyDownEvent(LogicalKeyboardKey.backquote);
        await tester.sendKeyUpEvent(LogicalKeyboardKey.backquote);
        await tester.sendKeyUpEvent(modifier);
        await tester.pumpAndSettle();
      }

      await press();
      expect(f.w.active, same(room));
      await press();
      expect(f.w.active, same(research));

      showDialog<void>(
        context: tester.element(find.byType(DesktopBar)),
        builder: (_) => const AlertDialog(content: Text('Over the tabs')),
      );
      await tester.pumpAndSettle();
      await press();
      expect(f.w.active, same(research));
      await tester.pumpWidget(const SizedBox());
    },
    variant: const TargetPlatformVariant({
      TargetPlatform.android,
      TargetPlatform.macOS,
    }),
  );
  testWidgets(
    'Ctrl+number gives the clicked tab a number its chip shows, then shows '
    'that tab alone from another; a dialog keeps the keys',
    (tester) async {
      final f = Fixture();
      await f.w.start();
      final room = await f.w.openApp(f.w.apps[1]);
      final browser = await f.w.openApp(f.w.apps[0]);
      SharedPreferences.setMockInitialValues({});
      final keys = TabKeys(f.w, await SharedPreferences.getInstance());
      tester.view.physicalSize = const Size(1400, 800);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await tester.pumpWidget(
        RelayApp(workspace: f.w, saveDraft: (_) async {}, tabKeys: keys),
      );
      await tester.pumpAndSettle();
      Future<void> press(LogicalKeyboardKey digit) async {
        await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
        await tester.sendKeyEvent(digit);
        await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);
        await tester.pumpAndSettle();
      }

      Finder chip(String text) => find.descendant(
        of: find.byType(WorkspaceTabs),
        matching: find.text(text),
      );

      await tester.tap(chip('Browser'));
      await tester.pumpAndSettle();
      await press(LogicalKeyboardKey.digit1);
      expect(keys.numberOf(browser), 1);
      expect(chip('1'), findsOneWidget);

      f.w.dropInSplit(room, browser, SplitSide.right);
      await tester.pumpAndSettle();
      showDialog<void>(
        context: tester.element(find.byType(DesktopBar)),
        builder: (_) => const AlertDialog(content: Text('Over the tabs')),
      );
      await tester.pumpAndSettle();
      await press(LogicalKeyboardKey.digit1);
      await press(LogicalKeyboardKey.digit2);
      expect((f.w.active, keys.numberOf(room)), (room, null));
      await tester.tapAt(const Offset(5, 5));
      await tester.pumpAndSettle();

      // Shown as a click on its chip shows it: alone, though it was a pane.
      await press(LogicalKeyboardKey.digit1);
      expect((f.w.active, f.w.shownSplit), (browser, null));
      await tester.pumpWidget(const SizedBox());
    },
  );
  testWidgets(
    'the shortcut ring fills while held, then its card says what the press did',
    (tester) async {
      final f = Fixture();
      await f.w.loadConfig();
      final tab = await f.w.openApp(f.w.apps.first);
      SharedPreferences.setMockInitialValues({});
      final keys = TabKeys(f.w, await SharedPreferences.getInstance());
      await tester.pumpWidget(
        RelayApp(workspace: f.w, saveDraft: (_) async {}, tabKeys: keys),
      );
      await tester.pumpAndSettle();
      final ring = find.descendant(
        of: find.byType(TabKeyNotice),
        matching: find.byType(CircularProgressIndicator),
      );
      double? value() => tester.widget<CircularProgressIndicator>(ring).value;

      await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
      await tester.sendKeyDownEvent(LogicalKeyboardKey.digit4);
      await tester.pump();
      expect(ring, findsNothing);
      await tester.pump(const Duration(milliseconds: 300));
      expect(value(), closeTo(.5, .02));
      expect(find.text('Hold to lock'), findsOneWidget);
      await tester.pump(const Duration(milliseconds: 300));
      expect(value(), 1);
      expect(find.text('Release to lock'), findsOneWidget);
      expect(keys.numberOf(tab), isNull);
      HardwareKeyboard.instance.handleKeyEvent(
        const KeyUpEvent(
          physicalKey: PhysicalKeyboardKey.digit4,
          logicalKey: LogicalKeyboardKey.digit4,
          timeStamp: Duration(milliseconds: 600),
        ),
      );
      await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);
      await tester.pump();
      expect(keys.locked(4), isTrue);
      expect(ring, findsNothing);
      expect(find.text('Ctrl+4 locked to ${tab.title}'), findsOneWidget);
      await tester.pump(TabKeyNotice.lifetime);
      expect(find.textContaining('Ctrl+4'), findsNothing);

      // A Windows page reports down before it knows how long the hold will be.
      void page(int heldMs) => keys.handlePageNumber(4, heldMs, (_) {});
      page(-1);
      await tester.pump(const Duration(milliseconds: 250));
      expect(value(), closeTo(250 / 600, .02));
      expect(find.text('Hold to unbind'), findsOneWidget);
      page(-2);
      await tester.pump();
      expect(ring, findsNothing);
      expect(keys.locked(4), isTrue);

      // The lock refuses another number at once, and the card says so.
      keys.handlePageNumber(5, -1, (_) {});
      await tester.pump();
      expect(find.text('Still locked to Ctrl+4'), findsOneWidget);

      page(-1);
      // The first paint can land after the entire hold has elapsed.
      await tester.pump(TabKeys.holdDuration);
      expect(find.text('Release to unbind'), findsOneWidget);
      // Windows can report just under 600 ms after the ring has filled.
      page(599);
      await tester.pump();
      expect(keys.numberOf(tab), isNull);
      expect(ring, findsNothing);

      page(-1);
      page(40);
      expect(keys.numberOf(tab), 4);
      expect(keys.locked(4), isFalse);
      page(-1);
      await tester.pump(const Duration(milliseconds: 605));
      expect(find.text('Release to lock'), findsOneWidget);
      page(599);
      await tester.pump();
      expect(keys.numberOf(tab), 4);
      expect(keys.locked(4), isTrue);

      // Native down and up can reach Flutter in the same frame.
      page(-1);
      page(600);
      expect(keys.numberOf(tab), isNull);
      await tester.pump();
      expect(find.text('Ctrl+4 unbound from ${tab.title}'), findsOneWidget);

      // A dialog hides the card, which does not start over after it.
      showDialog<void>(
        context: tester.element(find.byType(DesktopBar)),
        builder: (_) => const AlertDialog(content: Text('Over the tabs')),
      );
      await tester.pump();
      expect(find.textContaining('unbound'), findsNothing);
      await tester.pump(TabKeyNotice.lifetime);
      await tester.tapAt(const Offset(5, 5));
      await tester.pump();
      expect(find.textContaining('unbound'), findsNothing);
      await tester.pumpAndSettle();
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('with reduced motion an outcome still shows its whole time', (
    tester,
  ) async {
    tester.platformDispatcher.accessibilityFeaturesTestValue =
        const FakeAccessibilityFeatures(disableAnimations: true);
    addTearDown(tester.platformDispatcher.clearAccessibilityFeaturesTestValue);
    final f = Fixture();
    await f.w.loadConfig();
    await f.w.openApp(f.w.apps.first);
    SharedPreferences.setMockInitialValues({});
    final keys = TabKeys(f.w, await SharedPreferences.getInstance());
    await tester.pumpWidget(
      RelayApp(workspace: f.w, saveDraft: (_) async {}, tabKeys: keys),
    );
    await tester.pumpAndSettle();
    keys.handlePageNumber(4, -1, (_) {});
    keys.handlePageNumber(4, 40, (_) {});
    await tester.pump();
    await tester.pump(
      TabKeyNotice.lifetime - const Duration(milliseconds: 100),
    );
    expect(find.textContaining('Ctrl+4 bound to'), findsOneWidget);
    await tester.pump(const Duration(milliseconds: 100));
    expect(find.textContaining('Ctrl+4 bound to'), findsNothing);

    keys.handlePageNumber(5, -1, (_) {});
    keys.handlePageNumber(5, 40, (_) {});
    await tester.pump();
    expect(find.textContaining('Replaces Ctrl+4.'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'a locked number fits the narrowest selected tab',
    (tester) async {
      final f = Fixture();
      await f.w.loadConfig();
      final tab = await f.w.openApp(f.w.apps[1]);
      await tester.pumpWidget(
        MaterialApp(
          theme: workspaceTheme(Brightness.light),
          home: Center(
            child: SizedBox(
              width: TabOverflow.narrowest,
              height: 40,
              child: WorkspaceTabs(
                tabs: [tab],
                selected: tab,
                onSelect: (_) {},
                onClose: (_) {},
                number: (_) => 8,
                locked: (_) => true,
              ),
            ),
          ),
        ),
      );
      expect(tester.takeException(), isNull);
      expect(find.text('8'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    },
    variant: const TargetPlatformVariant({
      TargetPlatform.macOS,
      TargetPlatform.windows,
    }),
  );

  testWidgets('a click that moves a few pixels still selects the tab', (
    tester,
  ) async {
    final f = Fixture();
    await f.w.start();
    final room = await f.w.openApp(f.w.apps[1]);
    await f.w.openApp(f.w.apps[0]);
    tester.view.physicalSize = const Size(1400, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(RelayApp(workspace: f.w, saveDraft: (_) async {}));
    await tester.pumpAndSettle();
    final click = await tester.startGesture(
      tester.getCenter(
        find.descendant(
          of: find.byType(WorkspaceTabs),
          matching: find.text('Room layout'),
        ),
      ),
      kind: PointerDeviceKind.mouse,
    );
    await click.moveBy(const Offset(4, 3));
    await click.up();
    await tester.pumpAndSettle();
    expect(f.w.active, room);
    expect(f.w.shownSplit, isNull);
    await tester.pumpWidget(const SizedBox());
  });
  testWidgets('newest tab first is a saved setting and slides the tab left', (
    tester,
  ) async {
    final f = Fixture();
    await f.w.start();
    final room = await f.w.openApp(f.w.apps[1]);
    await f.w.openApp(f.w.apps[2]);
    // As wide as the strip had before the one bar, so one digit counts the
    // hidden tabs, which the test font fits.
    tester.view.physicalSize = const Size(1800, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(RelayApp(workspace: f.w, saveDraft: (_) async {}));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Workspace menu'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Tabs'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Newest tab first'));
    await tester.pumpAndSettle();
    expect(f.w.newestTabFirst, isTrue);
    expect(f.savedNewestFirst, [true]);

    Finder chip(String title) => find.descendant(
      of: find.byType(WorkspaceTabs),
      matching: find.text(title),
    );
    double left(String title) => tester.getTopLeft(chip(title)).dx;
    // The moving chip is drawn larger while it travels, then lands at rest.
    double width(String title) => tester
        .getRect(
          find.ancestor(of: chip(title), matching: find.byType(Material)).first,
        )
        .width;
    final start = left('Research'), end = left('Room layout');
    final rest = width('Research');
    await tester.tap(chip('Research'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 60));
    expect(f.w.tabs.last, room);
    expect(left('Research'), allOf(lessThan(start), greaterThan(end)));
    expect(width('Research'), greaterThan(rest));
    expect(width('Room layout'), moreOrLessEquals(rest));
    await tester.pumpAndSettle();
    expect(left('Research'), end);
    expect(left('Room layout'), start);
    expect(width('Research'), rest);

    // Once the tabs are at their narrowest, counters stand for those that do
    // not fit. A tab picked from the far end's list moves to the left end,
    // and the strip shows it there.
    for (var i = 0; i < 14; i++) {
      f.w.newTab();
    }
    await tester.pumpAndSettle();
    Finder counter(String side) => find.byWidgetPredicate(
      (widget) =>
          widget is Tooltip &&
          (widget.message?.endsWith('to the $side') ?? false),
    );
    expect(counter('left'), findsNothing);
    await tester.tap(counter('right'));
    await tester.pumpAndSettle();
    await tester.tap(
      find.descendant(
        of: find.byType(MenuItemButton),
        matching: find.text('Room layout'),
      ),
    );
    await tester.pumpAndSettle();
    expect(f.w.tabs.first, room);
    expect(counter('left'), findsNothing);
    expect(left('Room layout'), lessThan(left('Research')));
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'with newest tab first, clicking tab D of A B C D gives D A B C',
    (tester) async {
      final f = Fixture()
        ..configApps = [
          ...apps,
          {'id': 'notes', 'name': 'Notes', 'description': 'Notes'},
        ];
      await f.w.start();
      final [a, b, c, d] = [for (final app in f.w.apps) await f.w.openApp(app)];
      f.w.select(a);
      f.w.setNewestTabFirst(true);
      tester.view.physicalSize = const Size(1400, 800);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await tester.pumpWidget(
        RelayApp(workspace: f.w, saveDraft: (_) async {}),
      );
      await tester.pumpAndSettle();
      await tester.tap(
        find.descendant(
          of: find.byType(WorkspaceTabs),
          matching: find.text('Notes'),
        ),
      );
      await tester.pumpAndSettle();
      expect(f.w.tabs, [d, a, b, c]);
      expect(f.w.active, d);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'deleting a tab during insertion keeps the next tab interactive',
    (tester) async {
      final f = Fixture();
      await f.w.start();
      final room = await f.w.openApp(f.w.apps[1]);
      final page = room.page!;
      tester.view.physicalSize = const Size(1400, 800);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await tester.pumpWidget(
        RelayApp(workspace: f.w, saveDraft: (_) async {}),
      );
      await tester.tap(find.byTooltip('New tab'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 60));
      f.w.closeTab(f.w.active!);
      await tester.tap(find.byTooltip('New tab'));
      await tester.pumpAndSettle();
      expect(f.w.tabs, [room, f.w.active]);
      expect(find.byTooltip('Close New tab'), findsOneWidget);
      await tester.tap(find.byTooltip('Close New tab'));
      await tester.pumpAndSettle();
      expect(f.w.active?.page, same(page));
      expect(find.byTooltip('Close New tab'), findsNothing);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('a tab picked in the tab search, by Enter or a click, gives '
      'its page the keyboard', (tester) async {
    final f = Fixture();
    await f.w.start();
    final room = await f.w.openApp(f.w.apps[1]);
    final browser = await f.w.openApp(f.w.apps[0]);
    tester.view.physicalSize = const Size(1200, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final search = TabSearch(f.w.api, pause: const Duration(days: 1));
    await tester.pumpWidget(
      RelayApp(workspace: f.w, saveDraft: (_) async {}, tabSearch: search),
    );
    await tester.pumpAndSettle();
    Future<void> searchFor(String title) async {
      await openToolbarSearch(tester);
      tester.testTextInput.enterText(title);
      await tester.pumpAndSettle();
    }

    await searchFor(room.title);
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.pumpAndSettle();
    expect(f.w.active, room);
    expect((room.page! as FakePage).keyboardTaken, 1);

    await searchFor(browser.title);
    await tester.tap(
      find.descendant(
        of: find.byType(TabResultTile),
        matching: find.text(browser.title),
      ),
    );
    await tester.pumpAndSettle();
    expect(f.w.active, browser);
    expect((browser.page! as FakePage).keyboardTaken, 1);
    expect((room.page! as FakePage).keyboardTaken, 1);
  });

  testWidgets('the bar records chat toggles, and New tab closes chat in a '
      'narrow window', (tester) async {
    final f = Fixture();
    await f.w.start();
    tester.view.physicalSize = const Size(720, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(RelayApp(workspace: f.w, saveDraft: (_) async {}));
    await tester.pumpAndSettle();

    final panel = find.byKey(const ValueKey('conversation-panel'));
    expect(panel, findsOneWidget);
    await tester.tap(find.byTooltip('New tab'));
    await tester.pumpAndSettle();
    expect(panel, findsNothing);

    tester.view.physicalSize = const Size(1200, 800);
    await tester.pumpAndSettle();
    f.w.recorder.start();
    await tester.tap(find.byTooltip('Toggle chat'));
    await tester.pumpAndSettle();
    expect(panel, findsOneWidget);
    await tester.tap(find.byTooltip('New tab'));
    await tester.pumpAndSettle();
    expect(panel, findsOneWidget);
    await tester.tap(find.byTooltip('Toggle chat'));
    await tester.pumpAndSettle();
    expect(panel, findsNothing);
    expect(
      [
        for (final event in f.w.recorder.events)
          if (event['name'] case 'open chat' || 'close chat') event['name'],
      ],
      ['open chat', 'close chat'],
    );
    f.w.recorder.stop();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('returning to the app opens the conversation last opened on '
      'another device', (tester) async {
    final f = Fixture();
    await f.w.start();
    await tester.pumpWidget(RelayApp(workspace: f.w, saveDraft: (_) async {}));
    await tester.pumpAndSettle();
    expect(f.w.conversationId, isNull);
    f.current = 'elsewhere';
    tester.binding
      ..handleAppLifecycleStateChanged(AppLifecycleState.inactive)
      ..handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpAndSettle();
    expect(f.w.conversationId, 'elsewhere');
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('the toolbar shows where chat is, and a tab or Toggle chat ends '
      'chat only', (tester) async {
    final f = Fixture();
    await f.w.start();
    final room = await f.w.openApp(f.w.apps[1]);
    tester.view.physicalSize = const Size(1200, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(RelayApp(workspace: f.w, saveDraft: (_) async {}));
    await tester.pumpAndSettle();
    final toggle = find.byTooltip('Toggle chat');
    final panel = find.byKey(const ValueKey('conversation-panel'));
    final colors = Theme.of(tester.element(toggle)).colorScheme;
    Color? toggleColour() => tester
        .widget<Icon>(find.descendant(of: toggle, matching: find.byType(Icon)))
        .color;
    Object? selected() =>
        tester.widget<WorkspaceTabs>(find.byType(WorkspaceTabs)).selected;
    Future<void> chatOnly() async {
      await tester.tap(find.byTooltip('Workspace menu'));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(MenuItemButton, 'Chat only'));
      await tester.pumpAndSettle();
      expect(f.w.pageShown, isFalse);
    }

    expect(toggleColour(), colors.primary);
    expect(selected(), room);
    await chatOnly();
    expect(selected(), isNull);
    await tester.tap(
      find.descendant(
        of: find.byType(WorkspaceTabs),
        matching: find.text('Room layout'),
      ),
    );
    await tester.pumpAndSettle();
    expect(f.w.pageShown, isTrue);
    expect(selected(), room);
    expect(panel, findsOneWidget);

    await chatOnly();
    await tester.tap(toggle);
    await tester.pumpAndSettle();
    expect(f.w.pageShown, isTrue);
    expect(panel, findsNothing);
    expect(toggleColour(), colors.onSurfaceVariant);
    await tester.pumpWidget(const SizedBox());
  });
}
