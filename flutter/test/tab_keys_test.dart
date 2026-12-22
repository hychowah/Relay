import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/split_layout.dart';
import 'package:relay_flutter/relay_keys.dart';
import 'package:relay_flutter/tab_keys.dart';
import 'package:relay_flutter/workspace.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/fixture.dart';
import 'support/fake_page.dart';

/// Number keys over [f]'s workspace, hearing every key until [stop]; a jump
/// selects the tab and is added to [jumps].
Future<(TabKeys, VoidCallback stop)> tabKeys(
  Fixture f, [
  List<WorkspaceTab>? jumps,
]) async {
  final keys = TabKeys(f.w, await SharedPreferences.getInstance());
  bool handler(KeyEvent event) => keys.handle(event, (tab) {
    jumps?.add(tab);
    f.w.select(tab, alone: true);
  });
  HardwareKeyboard.instance.addHandler(handler);
  void stop() => HardwareKeyboard.instance.removeHandler(handler);
  addTearDown(() {
    stop();
    keys.dispose();
  });
  return (keys, stop);
}

LogicalKeyboardKey get _modifier =>
    defaultTargetPlatform == TargetPlatform.macOS
    ? LogicalKeyboardKey.metaLeft
    : LogicalKeyboardKey.controlLeft;

/// Presses [digit] with Cmd on the Mac and Ctrl elsewhere, or with [held].
Future<void> press(
  WidgetTester tester,
  LogicalKeyboardKey digit, {
  List<LogicalKeyboardKey>? held,
  bool repeat = false,
}) async {
  final modifiers = held ?? [_modifier];
  for (final key in modifiers) {
    await tester.sendKeyDownEvent(key);
  }
  await tester.sendKeyDownEvent(digit);
  if (repeat) await tester.sendKeyRepeatEvent(digit);
  await tester.sendKeyUpEvent(digit);
  for (final key in modifiers.reversed) {
    await tester.sendKeyUpEvent(key);
  }
}

/// A full physical chord with timestamps as the desktop engines deliver them.
Future<void> hold(
  WidgetTester tester,
  int number, {
  bool modifierFirst = false,
}) async {
  final (digit, logical) = RelayKey.tabNumber.keys[number];
  final keyboard = HardwareKeyboard.instance;
  final modifier = defaultTargetPlatform == TargetPlatform.macOS
      ? PhysicalKeyboardKey.metaLeft
      : PhysicalKeyboardKey.controlLeft;
  final chord = [(modifier, _modifier), (digit, logical)];
  for (final (physical, key) in chord) {
    keyboard.handleKeyEvent(
      KeyDownEvent(
        physicalKey: physical,
        logicalKey: key,
        timeStamp: Duration.zero,
      ),
    );
  }
  keyboard.handleKeyEvent(
    KeyRepeatEvent(
      physicalKey: digit,
      logicalKey: logical,
      timeStamp: const Duration(milliseconds: 400),
    ),
  );
  for (final (physical, key) in modifierFirst ? chord : chord.reversed) {
    keyboard.handleKeyEvent(
      KeyUpEvent(
        physicalKey: physical,
        logicalKey: key,
        timeStamp: const Duration(milliseconds: 800),
      ),
    );
  }
  await tester.pump();
}

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));

  testWidgets(
    'a number key binds the shown tab, jumps to it from another tab, and '
    'frees it on its own tab',
    (tester) async {
      final f = Fixture();
      addTearDown(f.w.dispose);
      await f.w.loadConfig();
      final jumps = <WorkspaceTab>[];
      final (keys, _) = await tabKeys(f, jumps);
      final desk = await f.w.openApp(f.w.apps[0]);
      final room = await f.w.openApp(f.w.apps[1]);
      expect(f.w.active, same(room));

      // A free number goes to the shown tab; held down, it stays there.
      await press(tester, LogicalKeyboardKey.digit1, repeat: true);
      expect(keys.numberOf(room), 1);
      // A tab holds one number: another frees the first.
      await press(tester, LogicalKeyboardKey.digit2);
      expect((keys.numberOf(room), keys.numberOf(desk)), (2, null));
      f.w.select(desk);
      await press(tester, LogicalKeyboardKey.digit1);
      expect(keys.numberOf(desk), 1);

      // Another tab's number shows that tab.
      await tester.sendKeyDownEvent(_modifier);
      await tester.sendKeyDownEvent(LogicalKeyboardKey.digit2);
      expect(f.w.active, same(room));
      expect(keys.holdFeedback, isNull);
      await tester.sendKeyRepeatEvent(LogicalKeyboardKey.digit2);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.digit2);
      await tester.sendKeyUpEvent(_modifier);
      expect(jumps, [room]);
      expect(f.w.active, same(room));

      // The other platform's modifier, or Shift with it, does nothing.
      final other = defaultTargetPlatform == TargetPlatform.macOS
          ? LogicalKeyboardKey.controlLeft
          : LogicalKeyboardKey.metaLeft;
      await press(tester, LogicalKeyboardKey.digit1, held: [other]);
      await press(
        tester,
        LogicalKeyboardKey.digit1,
        held: [_modifier, LogicalKeyboardKey.shiftLeft],
      );
      expect(jumps, [room]);
      expect(f.w.active, same(room));

      // The shown tab's own number frees it.
      await press(tester, LogicalKeyboardKey.digit2);
      expect((keys.numberOf(room), jumps.length), (null, 1));
    },
    variant: TargetPlatformVariant({
      TargetPlatform.windows,
      TargetPlatform.macOS,
    }),
  );

  testWidgets('each press on the shown tab reports what it did', (
    tester,
  ) async {
    final f = Fixture();
    addTearDown(f.w.dispose);
    await f.w.loadConfig();
    final desk = await f.w.openApp(f.w.apps[0]);
    final room = await f.w.openApp(f.w.apps[1]);
    final (keys, _) = await tabKeys(f);
    (TabKeyResult, int, int?)? reported() => switch (keys.outcome) {
      final o? => (o.result, o.number, o.replaced),
      null => null,
    };

    await press(tester, LogicalKeyboardKey.digit1);
    expect(reported(), (TabKeyResult.bound, 1, null));
    expect(keys.outcome!.title, room.title);
    await press(tester, LogicalKeyboardKey.digit2);
    expect(reported(), (TabKeyResult.bound, 2, 1));
    await press(tester, LogicalKeyboardKey.digit2);
    expect(reported(), (TabKeyResult.unbound, 2, null));
    await hold(tester, 3);
    expect(reported(), (TabKeyResult.locked, 3, null));
    await press(tester, LogicalKeyboardKey.digit3);
    expect(reported(), (TabKeyResult.refused, 3, null));

    // Showing another tab says enough by itself, by number too.
    f.w.select(desk);
    expect(reported(), isNull);
    await press(tester, LogicalKeyboardKey.digit3);
    expect((f.w.active, reported()), (room, null));

    // Another number on a locked tab is refused before the key comes up.
    await tester.sendKeyDownEvent(_modifier);
    await tester.sendKeyDownEvent(LogicalKeyboardKey.digit4);
    expect(reported(), (TabKeyResult.refused, 3, null));
    expect(keys.holdFeedback, isNull);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.digit4);
    await tester.sendKeyUpEvent(_modifier);
    expect((keys.numberOf(room), keys.locked(3)), (3, true));

    // A press the page lost did nothing, so it reports nothing.
    f.w.select(desk);
    keys.handlePageNumber(5, -1, f.w.select);
    keys.handlePageNumber(5, -2, f.w.select);
    expect((reported(), keys.numberOf(desk)), (null, null));
  });

  testWidgets('a Windows page switches on down and ignores a long release', (
    tester,
  ) async {
    final f = Fixture();
    addTearDown(f.w.dispose);
    await f.w.loadConfig();
    final room = await f.w.openApp(f.w.apps[1]);
    final (keys, _) = await tabKeys(f);
    await press(tester, LogicalKeyboardKey.digit1);
    f.w.newTab();
    keys.handlePageNumber(1, -1, f.w.select);
    expect(f.w.active, same(room));
    expect(keys.holdFeedback, isNull);
    keys.handlePageNumber(1, 800, f.w.select);
    expect((keys.numberOf(room), keys.locked(1)), (1, false));
  });

  testWidgets('numbers survive restart and reopen a closed tab', (
    tester,
  ) async {
    final f = Fixture();
    addTearDown(f.w.dispose);
    await f.w.loadConfig();
    final desk = await f.w.openApp(f.w.apps[0]);
    final (first, stop) = await tabKeys(f);
    await press(tester, LogicalKeyboardKey.digit3);
    f.w.newTab();
    await press(tester, LogicalKeyboardKey.digit4);
    final blank = f.w.active!;
    expect((first.numberOf(desk), first.numberOf(blank)), (3, 4));
    stop();

    // A restarted client restores its tabs, an empty one too, with their ids.
    final restarted = Fixture(session: f.w.session());
    addTearDown(restarted.w.dispose);
    await restarted.w.start();
    final (keys, _) = await tabKeys(restarted);
    final [restored, empty] = restarted.w.tabs;
    expect((restored.id, keys.numberOf(restored)), (desk.id, 3));
    expect((empty.id, keys.numberOf(empty)), (blank.id, 4));

    // Closing a tab keeps its destination.
    final room = await restarted.w.openApp(restarted.w.apps[1]);
    restarted.w.closeTab(restored);
    expect(restarted.w.active, same(room));
    await tester.sendKeyDownEvent(_modifier);
    await tester.sendKeyDownEvent(LogicalKeyboardKey.digit3);
    expect(keys.numberOf(room), 4);
    expect(restarted.w.active, isNot(same(room)));
    expect(restarted.w.active!.appId, restored.appId);
    expect(keys.numberOf(restarted.w.active!), 3);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.digit3);
    await tester.sendKeyUpEvent(_modifier);
    expect(keys.numberOf(restarted.w.active!), 3);
  });

  testWidgets(
    'hold locks once, protects against taps and reassignment, and holds again to clear',
    (tester) async {
      final f = Fixture();
      addTearDown(f.w.dispose);
      await f.w.loadConfig();
      final room = await f.w.openApp(f.w.apps[1]);
      final (keys, _) = await tabKeys(f);
      await hold(tester, 0, modifierFirst: true);
      await press(tester, LogicalKeyboardKey.digit0);
      await press(tester, LogicalKeyboardKey.digit9);
      expect(keys.numberOf(room), 0);
      expect(keys.locked(0), isTrue);
      f.w.newTab();
      await press(tester, LogicalKeyboardKey.digit0);
      expect(f.w.active, same(room));
      f.w.closeTab(room);
      // Holding through a reopen cannot unbind the destination.
      await hold(tester, 0);
      expect(keys.numberOf(f.w.active!), 0);
      expect(keys.locked(0), isTrue);
      await hold(tester, 0);
      expect(keys.numberOf(f.w.active!), isNull);
      await press(tester, LogicalKeyboardKey.digit0);
      expect(keys.numberOf(f.w.active!), 0);
      expect(keys.locked(0), isFalse);
    },
    variant: TargetPlatformVariant({
      TargetPlatform.windows,
      TargetPlatform.macOS,
    }),
  );

  testWidgets(
    'a locked Browser shortcut reopens the last address on its VPN route after restart',
    (tester) async {
      final f = Fixture();
      addTearDown(f.w.dispose);
      await f.w.loadConfig();
      final browser = await f.w.openApp(f.w.apps[0]);
      final (_, stop) = await tabKeys(f);
      await press(tester, LogicalKeyboardKey.digit6);
      await hold(tester, 6);
      await f.w.toggleVpn();
      (browser.page! as FakePage)
        ..url = 'https://example.org/saved'
        ..changed(true);
      f.w.closeTab(browser);
      stop();
      final restarted = Fixture();
      addTearDown(restarted.w.dispose);
      await restarted.w.loadConfig();
      final (keys, _) = await tabKeys(restarted);
      await press(tester, LogicalKeyboardKey.digit6);
      final reopened = restarted.w.tabs.single;
      await reopened.reloading;
      final page = restarted.pages.single;
      expect(page.spec.vpn, isTrue);
      expect(page.navigated, ['restore https://example.org/saved']);
      expect((keys.numberOf(reopened), keys.locked(6)), (6, true));
      await press(tester, LogicalKeyboardKey.digit6);
      expect(restarted.w.tabs.single, same(reopened));
    },
  );

  testWidgets('an old saved number attaches when its tab restores', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({'tabKeys': '{"8":"old-tab"}'});
    final f = Fixture(
      session: {
        'tabs': [
          {'id': 'old-tab', 'appId': 'room-layout'},
        ],
        'active': 0,
      },
    );
    addTearDown(f.w.dispose);
    final (keys, _) = await tabKeys(f);
    await f.w.start();
    final room = f.w.tabs.single;
    expect((keys.numberOf(room), keys.locked(8)), (8, false));
    await hold(tester, 8);
    f.w.closeTab(room);
    final manuallyOpened = await f.w.openApp(f.w.apps[1]);
    expect((keys.numberOf(manuallyOpened), keys.locked(8)), (8, true));
  });

  testWidgets(
    'a numbered blank and a reopened app keep distinct locked destinations',
    (tester) async {
      final f = Fixture();
      addTearDown(f.w.dispose);
      await f.w.loadConfig();
      final (keys, _) = await tabKeys(f);
      final room = await f.w.openApp(f.w.apps[1]);
      await hold(tester, 1);
      f.w.closeTab(room);
      f.w.newTab();
      await hold(tester, 2);
      final reopened = await f.w.openApp(f.w.apps[1]);
      expect(keys.numberOf(reopened), 1);
      await press(tester, LogicalKeyboardKey.digit2);
      expect(f.w.active!.appId, isNull);
      expect(keys.numberOf(f.w.active!), 2);
      await press(tester, LogicalKeyboardKey.digit1);
      expect(f.w.active, same(reopened));
      expect((keys.locked(1), keys.locked(2)), (true, true));
    },
  );

  testWidgets('a numbered report reopens at its source revision', (
    tester,
  ) async {
    final f = Fixture();
    addTearDown(f.w.dispose);
    await f.w.loadConfig();
    await tabKeys(f);
    final report = await f.w.openSource(deskReport);
    await hold(tester, 3);
    f.w.closeTab(report);
    await press(tester, LogicalKeyboardKey.digit3);
    await f.w.active!.reloading;
    expect(f.w.active!.report?['source'], deskReport);
  });

  testWidgets(
    'a closed split shares a numbered pane and follows its route switch until close',
    (tester) async {
      final f = Fixture();
      addTearDown(f.w.dispose);
      await f.w.loadConfig();
      final (keys, _) = await tabKeys(f);
      final room = await f.w.openApp(f.w.apps[1]);
      final browser = await f.w.openApp(f.w.apps[0]);
      await hold(tester, 1);
      f.w.dropInSplit(browser, room, SplitSide.right);
      await hold(tester, 2);
      f.w.closeTab(f.w.shownSplit!);
      (browser.page! as FakePage)
        ..url = 'https://example.org/latest'
        ..changed(true);
      f.holdPages = Completer<void>();
      final switching = f.w.toggleVpn();
      await tester.pump();
      expect(browser.vpn, isTrue);
      f.w.closeTab(browser);
      f.holdPages!.complete();
      f.holdPages = null;
      await switching;
      await press(tester, LogicalKeyboardKey.digit2);
      final pane = f.w.shownSplit!.focus;
      await pane.reloading;
      expect(keys.numberOf(pane), 1);
      final page = pane.page! as FakePage;
      expect(
        (page.spec.vpn, page.navigated.single),
        (true, 'restore https://example.org/latest'),
      );
      await press(tester, LogicalKeyboardKey.digit1);
      expect(f.w.active, same(pane));
      expect(f.w.tabs.where((t) => t.isBrowser).length, 1);
    },
  );

  testWidgets(
    'a split on screen takes the number as one tab, which shows the split '
    'again and keeps its number across a restart',
    (tester) async {
      final f = Fixture();
      addTearDown(f.w.dispose);
      await f.w.loadConfig();
      final desk = await f.w.openApp(f.w.apps[0]);
      final room = await f.w.openApp(f.w.apps[1]);
      f.w.dropInSplit(room, desk, SplitSide.right);
      final split = f.w.shownSplit!;
      final (keys, stop) = await tabKeys(f);
      await press(tester, LogicalKeyboardKey.digit5);
      expect((keys.numberOf(split), keys.numberOf(room)), (5, null));

      // From another tab, the number shows the whole split.
      f.w.newTab();
      expect(f.w.shownSplit, isNull);
      await press(tester, LogicalKeyboardKey.digit5);
      expect(f.w.shownSplit, same(split));
      stop();

      final restarted = Fixture(session: f.w.session());
      addTearDown(restarted.w.dispose);
      await restarted.w.start();
      final (again, _) = await tabKeys(restarted);
      final restored = restarted.w.tabs.whereType<SplitTab>().single;
      expect((restored.id, again.numberOf(restored)), (split.id, 5));
      await hold(tester, 5);
      final panes = restored.layout.tabs;
      restarted.w.closeTab(restored);
      restarted.w.closeTab(panes.last);
      await press(tester, LogicalKeyboardKey.digit5);
      final reopened = restarted.w.shownSplit!;
      expect(reopened.layout.tabs.first, same(panes.first));
      expect(reopened.layout.tabs.last.appId, panes.last.appId);
      expect((again.numberOf(reopened), again.locked(5)), (5, true));
    },
  );
}
