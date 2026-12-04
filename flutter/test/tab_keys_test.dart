import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/split_layout.dart';
import 'package:relay_flutter/tab_keys.dart';
import 'package:relay_flutter/workspace.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/fixture.dart';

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
      await press(tester, LogicalKeyboardKey.digit2);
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

  testWidgets('numbers survive a restart, and a closed tab frees its number', (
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

    // Closed, its number goes to the shown tab.
    final room = await restarted.w.openApp(restarted.w.apps[1]);
    restarted.w.closeTab(restored);
    expect(restarted.w.active, same(room));
    await press(tester, LogicalKeyboardKey.digit3);
    expect(keys.numberOf(room), 3);
  });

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
    },
  );
}
