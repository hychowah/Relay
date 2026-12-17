import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/previous_tab.dart';
import 'package:relay_flutter/split_layout.dart';

import 'support/fixture.dart';

/// The key over [f]'s workspace, which shows a tab alone as the shell does.
void previousTab(Fixture f) {
  final previous = PreviousTab(f.w);
  bool handler(KeyEvent event) =>
      previous.handle(event, (tab) => f.w.select(tab, alone: true));
  HardwareKeyboard.instance.addHandler(handler);
  addTearDown(() {
    HardwareKeyboard.instance.removeHandler(handler);
    previous.dispose();
  });
}

/// Presses ` with Cmd on the Mac and Ctrl elsewhere, or with [held].
Future<void> press(
  WidgetTester tester, {
  List<LogicalKeyboardKey>? held,
  bool repeat = false,
}) async {
  final modifiers =
      held ??
      [
        defaultTargetPlatform == TargetPlatform.macOS
            ? LogicalKeyboardKey.metaLeft
            : LogicalKeyboardKey.controlLeft,
      ];
  for (final key in modifiers) {
    await tester.sendKeyDownEvent(key);
  }
  await tester.sendKeyDownEvent(LogicalKeyboardKey.backquote);
  if (repeat) await tester.sendKeyRepeatEvent(LogicalKeyboardKey.backquote);
  await tester.sendKeyUpEvent(LogicalKeyboardKey.backquote);
  for (final key in modifiers.reversed) {
    await tester.sendKeyUpEvent(key);
  }
}

void main() {
  testWidgets(
    'Ctrl+`, or Cmd+` on the Mac, flips between the last two tabs shown, '
    'once even held down',
    (tester) async {
      final f = Fixture();
      addTearDown(f.w.dispose);
      await f.w.loadConfig();
      final browser = await f.w.openApp(f.w.apps[0]);
      previousTab(f);

      // Nothing was shown before the only tab.
      await press(tester);
      expect(f.w.active, same(browser));

      final room = await f.w.openApp(f.w.apps[1]);
      final research = await f.w.openApp(f.w.apps[2]);
      await press(tester, repeat: true);
      expect(f.w.active, same(room));
      await press(tester);
      expect(f.w.active, same(research));

      // The key alone, or with Shift, is not Relay's.
      await press(tester, held: []);
      await press(
        tester,
        held: [
          defaultTargetPlatform == TargetPlatform.macOS
              ? LogicalKeyboardKey.metaLeft
              : LogicalKeyboardKey.controlLeft,
          LogicalKeyboardKey.shiftLeft,
        ],
      );
      expect(f.w.active, same(research));
    },
    variant: TargetPlatformVariant({
      TargetPlatform.windows,
      TargetPlatform.macOS,
    }),
  );

  testWidgets('a closed tab is skipped for the one shown before it', (
    tester,
  ) async {
    final f = Fixture();
    addTearDown(f.w.dispose);
    await f.w.loadConfig();
    final browser = await f.w.openApp(f.w.apps[0]);
    previousTab(f);
    final room = await f.w.openApp(f.w.apps[1]);
    final research = await f.w.openApp(f.w.apps[2]);
    f.w.select(browser);
    f.w.select(research);
    f.w.select(room);

    f.w.closeTab(research);
    await press(tester);
    expect(f.w.active, same(browser));
  });

  testWidgets('a split is one stop, and a tab opened behind is none', (
    tester,
  ) async {
    final f = Fixture();
    addTearDown(f.w.dispose);
    await f.w.loadConfig();
    final browser = await f.w.openApp(f.w.apps[0]);
    previousTab(f);
    final room = await f.w.openApp(f.w.apps[1]);
    final research = await f.w.openApp(f.w.apps[2]);
    f.w.dropInSplit(room, browser, SplitSide.left);
    final split = f.w.shownSplit!;
    f.w.select(research, alone: true);

    await press(tester);
    expect(f.w.shownSplit, same(split));
    await press(tester);
    expect((f.w.shownSplit, f.w.active), (null, research));

    await f.w.openInNewTab(
      research.id,
      'https://a.example/',
      vpn: false,
      local: false,
      show: false,
    );
    await press(tester);
    expect(f.w.shownSplit, same(split));
  });

  test('tabs by last use: the shown one first, then those shown before it, '
      'then tabs never shown in strip order', () async {
    final f = Fixture();
    addTearDown(f.w.dispose);
    await f.w.loadConfig();
    final browser = await f.w.openApp(f.w.apps[0]);
    final previous = PreviousTab(f.w);
    addTearDown(previous.dispose);
    final room = await f.w.openApp(f.w.apps[1]);
    final research = await f.w.openApp(f.w.apps[2]);
    f.w.select(browser);
    await f.w.openInNewTab(
      research.id,
      'https://a.example/',
      vpn: false,
      local: false,
      show: false,
    );
    final behind = f.w.tabs.singleWhere(
      (tab) => ![browser, room, research].contains(tab),
    );

    expect(previous.byLastUse, [browser, research, room, behind]);
  });
}
