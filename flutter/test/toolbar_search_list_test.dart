import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/tab_picks.dart';
import 'package:relay_flutter/tab_search.dart';
import 'package:relay_flutter/toolbar_search_input.dart';
import 'package:relay_flutter/toolbar_search_list.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/fake_page.dart';
import 'support/fixture.dart';
import 'support/phone.dart';
import 'support/toolbar_search.dart';

void main() {
  testWidgets(
    'the toolbar search lists open tabs beside visited pages, Enter switches to '
    'a tab whose title starts with the text, and Alt numbers open a row',
    (tester) async {
      final f = Fixture()
        ..historyPages = [
          {'url': 'https://github.com/', 'title': 'GitHub'},
          {'url': 'https://gist.github.com/', 'title': 'Gist'},
          {'url': 'https://docs.github.com/', 'title': 'GitHub Docs'},
        ];
      await f.w.start();
      final hub = await f.w.openApp(f.w.apps[0]);
      (hub.page! as FakePage)
        ..title = 'GitHub'
        ..url = 'https://github.com/';
      final here = await f.w.openApp(f.w.apps[0]);
      final page = here.page! as FakePage;
      SharedPreferences.setMockInitialValues({});
      final picks = TabPicks(await SharedPreferences.getInstance());
      tester.view.physicalSize = const Size(1400, 800);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await tester.pumpWidget(
        RelayApp(
          workspace: f.w,
          saveDraft: (_) async {},
          tabSearch: TabSearch(
            f.w.api,
            pause: const Duration(days: 1),
            picks: picks,
          ),
        ),
      );
      await tester.pumpAndSettle();
      // Entered at once over the whole text, so nothing fills in.
      Future<void> type(String text) async {
        f.w.select(here);
        await tester.pumpAndSettle();
        await openToolbarSearch(tester);
        final controller = tester.widget<TextField>(toolbarField).controller!;
        controller.selection = TextSelection(
          baseOffset: 0,
          extentOffset: controller.text.length,
        );
        await tester.enterText(toolbarField, text);
        await tester.pumpAndSettle();
      }

      Future<void> keys(List<LogicalKeyboardKey> keys) async {
        for (final key in keys) {
          await tester.sendKeyEvent(key);
        }
        await tester.pumpAndSettle();
      }

      Future<void> submit() async {
        await tester.testTextInput.receiveAction(TextInputAction.done);
        await tester.pumpAndSettle();
      }

      double top(String text) => tester.getTopLeft(find.text(text)).dy;

      // GitHub's own page is open, so it is listed only as the tab.
      // Enter's top row and the tab's own each say they switch to it.
      await type('git');
      expect(find.text('Switch to tab'), findsNWidgets(2));
      expect(find.text('https://github.com/'), findsNothing);
      expect(find.text('Gist'), findsOneWidget);
      expect(top('Tabs'), top('History'));
      await submit();
      expect(f.w.active, hub);
      expect((hub.page! as FakePage).keyboardTaken, 1);
      expect(picks.count(hub, 'gi'), 1);

      // Down goes to the first tab, Right to the first visited page.
      await type('git');
      await keys([LogicalKeyboardKey.arrowDown, LogicalKeyboardKey.arrowRight]);
      await submit();
      expect(
        (f.w.active, page.navigated.last),
        (here, 'https://gist.github.com/'),
      );

      // Alt shows the keys, Alt+Shift+2 opens the second page, Alt+1 the
      // first tab.
      await type('git');
      await tester.sendKeyDownEvent(LogicalKeyboardKey.altLeft);
      await tester.pumpAndSettle();
      expect(find.text('1'), findsOneWidget);
      expect(find.text('⇧2'), findsOneWidget);
      await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
      await tester.sendKeyEvent(LogicalKeyboardKey.digit2);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.altLeft);
      await tester.pumpAndSettle();
      expect(page.navigated.last, 'https://docs.github.com/');
      await type('git');
      await tester.sendKeyDownEvent(LogicalKeyboardKey.altLeft);
      await tester.sendKeyEvent(LogicalKeyboardKey.digit1);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.altLeft);
      await tester.pumpAndSettle();
      expect(f.w.active, hub);

      // With a page filled in, Enter opens it, though a tab's title starts
      // with the typed text.
      final dodo = await f.w.openApp(f.w.apps[0]);
      (dodo.page! as FakePage)
        ..title = 'Dodo'
        ..url = 'https://dodo.test/';
      await type('d');
      tester.testTextInput.updateEditingValue(
        const TextEditingValue(
          text: 'do',
          selection: TextSelection.collapsed(offset: 2),
        ),
      );
      await tester.pumpAndSettle();
      expect(
        tester.widget<TextField>(toolbarField).controller!.text,
        'docs.github.com',
      );
      expect(
        find.descendant(
          of: find.byType(ToolbarSearchList),
          matching: find.text('Dodo'),
        ),
        findsOneWidget,
      );
      expect(find.text('Go to address'), findsOneWidget);
      await submit();
      expect(
        (f.w.active, page.navigated.last),
        (here, 'https://docs.github.com/'),
      );

      // An address that does not parse, half typed or pasted, is a search.
      f.historyPages = [
        {
          'url': 'https://github.com/owner/repo',
          'title': 'github.com:owner/repo',
        },
      ];
      await type('github.com:owner/repo');
      expect(
        find.descendant(
          of: find.byType(ToolbarSearchList),
          matching: find.text('Search'),
        ),
        findsOneWidget,
      );

      // A narrow list puts the tabs above the visited pages.
      tester.view.physicalSize = const Size(600, 800);
      await type('git');
      expect(top('Tabs'), lessThan(top('History')));
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'an app that no tab shows is listed below the matching tabs once its '
    'name is typed, and a pick opens it in a tab of its own',
    (tester) async {
      SharedPreferences.setMockInitialValues({});
      final f = Fixture();
      await f.w.start();
      final ideas = await f.w.openApp(f.w.apps[0]);
      final here = await f.w.openApp(f.w.apps[0]);
      (ideas.page! as FakePage)
        ..title = 'Room ideas'
        ..url = 'https://rooms.test/';
      tester.view.physicalSize = const Size(1400, 800);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final tabs = TabSearch(f.w.api, pause: const Duration(days: 1));
      await tester.pumpWidget(
        RelayApp(workspace: f.w, saveDraft: (_) async {}, tabSearch: tabs),
      );
      await tester.pumpAndSettle();
      Finder row(String text) => find.descendant(
        of: find.byType(ToolbarSearchList),
        matching: find.text(text),
      );
      Future<void> type(String text) async {
        f.w.select(here);
        await tester.pumpAndSettle();
        await openToolbarSearch(tester);
        await tester.enterText(toolbarField, text);
        await tester.pumpAndSettle();
      }

      await type('room');
      // Enter's top row and the tab's own.
      expect(row('Room ideas'), findsNWidgets(2));
      expect(row('Open app'), findsOneWidget);
      // Below the matching tab, in the same column: the second row.
      await tester.sendKeyDownEvent(LogicalKeyboardKey.altLeft);
      await tester.sendKeyEvent(LogicalKeyboardKey.digit2);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.altLeft);
      await tester.pumpAndSettle();
      expect(f.w.active?.appId, 'room-layout');
      f.w.closeTab(f.w.active!);

      await type('room');
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
      await tester.testTextInput.receiveAction(TextInputAction.done);
      await tester.pumpAndSettle();
      expect(f.w.active?.appId, 'room-layout');
      expect(toolbarField, findsNothing);

      // Open now, it is listed as a tab.
      await type('room');
      expect(row('Room layout'), findsWidgets);
      expect(row('Open app'), findsNothing);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets("an app registered after Relay started is listed by the phone's "
      'search, also when the app list answers after its name is typed', (
    tester,
  ) async {
    final f = await shown(tester, search: true);
    await f.w.openApp(f.w.apps[0]);
    await tester.pumpAndSettle();
    f.configApps.add({
      'id': 'reader',
      'name': 'Reader',
      'description': 'Books',
      'protocolVersion': 2,
    });
    final config = f.holdConfig = Completer();
    await tester.tap(find.byTooltip(toolbarSearchHint));
    await tester.pumpAndSettle();
    await tester.enterText(toolbarField, 'reader');
    await tester.pumpAndSettle();
    expect(find.text('Open app'), findsNothing);

    config.complete();
    await tester.pumpAndSettle();
    await tester.tap(find.text('Open app'));
    await tester.pumpAndSettle();
    expect(f.w.active?.appId, 'reader');
    await tester.pumpWidget(const SizedBox());
  });
}
