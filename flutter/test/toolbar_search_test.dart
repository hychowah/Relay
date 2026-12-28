import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/tab_picks.dart';
import 'package:relay_flutter/tab_pictures.dart';
import 'package:relay_flutter/tab_search.dart';
import 'package:relay_flutter/tab_search_box.dart';
import 'package:relay_flutter/desktop_bar.dart';
import 'package:relay_flutter/tab_pill.dart';
import 'package:relay_flutter/toolbar_search.dart';
import 'package:relay_flutter/toolbar_search_list.dart';
import 'package:relay_flutter/workspace.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/browser_tab.dart';
import 'support/fake_page.dart';
import 'support/fixture.dart';
import 'support/tab_search_relay.dart';
import 'support/toolbar_search.dart';

void main() {
  testWidgets(
    'Ctrl+Shift+F opens the box empty; a tab picked from it, by keys or a '
    'click, shows with the keyboard on its page and comes first for that '
    'text next time; Esc closes the box and gives the page the keyboard',
    (tester) async {
      SharedPreferences.setMockInitialValues({});
      final f = Fixture();
      await f.w.start();
      final chicken = await f.w.openApp(f.w.apps[0]);
      final thai = await f.w.openApp(f.w.apps[0]);
      final here = await f.w.openApp(f.w.apps[0]);
      (chicken.page! as FakePage)
        ..title = 'Chicken curry'
        ..url = 'https://food.test/a';
      (thai.page! as FakePage)
        ..title = 'Thai curry'
        ..url = 'https://thai.test/b';
      wide(tester);
      final tabs = TabSearch(
        f.w.api,
        pause: const Duration(days: 1),
        picks: TabPicks(await SharedPreferences.getInstance()),
      );
      await tester.pumpWidget(
        RelayApp(workspace: f.w, saveDraft: (_) async {}, tabSearch: tabs),
      );
      await tester.pumpAndSettle();
      FakePage page(WorkspaceTab tab) => tab.page! as FakePage;
      Finder row(String title) => find.descendant(
        of: find.byType(ToolbarSearchList),
        matching: find.text(title),
      );
      Future<void> type(String text) async {
        f.w.select(here);
        await tester.pumpAndSettle();
        await openToolbarSearch(tester);
        expect(tester.widget<TextField>(toolbarField).controller!.text, '');
        await tester.enterText(toolbarField, text);
        await tester.pumpAndSettle();
      }

      await type('curry');
      final [first, second] = tabs.results;
      expect({first, second}, {chicken, thai});
      expect(row(second.title), findsOneWidget);
      final taken = page(second).keyboardTaken;
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
      await submit(tester);
      expect(f.w.active, second);
      expect(toolbarField, findsNothing);
      expect(page(second).keyboardTaken, taken + 1);

      await type('curry');
      expect(tabs.results.first, second);
      await tester.tap(row(first.title));
      await tester.pumpAndSettle();
      expect(f.w.active, first);

      await type('curry');
      final before = page(here).keyboardTaken;
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      expect(toolbarField, findsNothing);
      expect(tabs.open, isFalse);
      expect(row('Thai curry'), findsNothing);
      expect(page(here).keyboardTaken, before + 1);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'Ctrl+Shift+F, or Cmd+Shift+F on the Mac, opens the box empty, taking '
    'the keyboard from another field, and Ctrl+L, or Cmd+L, opens it with '
    "the selected Browser tab's address selected",
    (tester) async {
      final f = Fixture();
      addTearDown(f.w.dispose);
      await f.w.start();
      await f.w.openApp(f.w.apps[0]);
      final tabs = TabSearch(
        TabSearchRelay().api,
        pause: const Duration(days: 1),
      );
      addTearDown(tabs.dispose);
      tabs.follow([browserTab('a', 'Chicken curry', 'https://food.test/a')]);
      final search = ToolbarSearch(
        f.w,
        tabs: tabs,
        onSwitch: (_) {},
        onOpenApp: (_) {},
      );
      addTearDown(search.dispose);
      final chat = FocusNode();
      addTearDown(chat.dispose);
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Column(
              children: [
                SizedBox(height: 48, child: _toolbar(search)),
                TextField(focusNode: chat),
              ],
            ),
          ),
        ),
      );
      chat.requestFocus();
      await tester.pump();

      // The other platform's shortcut leaves the box closed.
      final mac = defaultTargetPlatform == TargetPlatform.macOS;
      final other = mac
          ? LogicalKeyboardKey.controlLeft
          : LogicalKeyboardKey.metaLeft;
      await tester.sendKeyDownEvent(other);
      await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
      await tester.sendKeyEvent(LogicalKeyboardKey.keyF);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
      await tester.sendKeyUpEvent(other);
      await tester.pumpAndSettle();
      expect(search.isOpen, isFalse);

      await pressCommand(tester, LogicalKeyboardKey.keyF, shift: true);
      expect(search.isOpen, isTrue);
      expect(chat.hasFocus, isFalse);
      expect(search.controller.text, '');
      // Typed text goes where the keyboard is, without a tap.
      tester.testTextInput.enterText('curry');
      await tester.pump();
      expect(find.text('Chicken curry'), findsOneWidget);

      await pressCommand(tester, LogicalKeyboardKey.keyL);
      expect(
        search.controller.value,
        const TextEditingValue(
          text: 'https://example.com/desk',
          selection: TextSelection(baseOffset: 0, extentOffset: 24),
        ),
      );
      expect(find.text('Chicken curry'), findsNothing);
      await tester.pumpWidget(const SizedBox());
    },
    variant: TargetPlatformVariant({
      TargetPlatform.windows,
      TargetPlatform.macOS,
    }),
  );

  testWidgets(
    'the box asks the server for visited pages as the user types, and opens '
    'the text or a picked page in the selected tab',
    (tester) async {
      final f = Fixture()
        ..historyPages = [
          {'url': 'https://example.com/', 'title': ''},
          {'url': 'https://example.com/desk', 'title': 'Desk'},
          {'url': 'https://news.example/', 'title': 'News'},
        ];
      await f.w.start();
      await f.w.openApp(f.w.apps[0]);
      final page = f.pages.single;
      wide(tester);
      await tester.pumpWidget(
        RelayApp(workspace: f.w, saveDraft: (_) async {}),
      );
      await tester.pumpAndSettle();
      // Entered at once over the whole text, as a paste, so nothing fills in.
      Future<void> type(String text) async {
        await openToolbarSearch(tester);
        final controller = tester.widget<TextField>(toolbarField).controller!;
        controller.selection = TextSelection(
          baseOffset: 0,
          extentOffset: controller.text.length,
        );
        await tester.enterText(toolbarField, text);
        await tester.pumpAndSettle();
      }

      // The address the box opens with asks for nothing.
      await tester.tap(
        find.descendant(
          of: find.byType(TabPill),
          matching: find.text('example.com'),
        ),
      );
      await tester.pumpAndSettle();
      expect(
        tester.widget<TextField>(toolbarField).controller!.selection,
        const TextSelection(baseOffset: 0, extentOffset: 24),
      );
      expect(f.history, isEmpty);
      expect(find.text('Desk'), findsNothing);

      // Browsing history stays out of bug recordings.
      f.w.recorder.start();
      await type('exa');
      expect(f.history, ['suggest exa']);
      expect(find.text('Desk'), findsOneWidget);
      expect(find.text('News'), findsOneWidget);
      final taken = page.keyboardTaken;
      await submit(tester);
      expect(page.navigated, ['exa'], reason: 'nothing was highlighted');
      expect(toolbarField, findsNothing);
      expect(page.keyboardTaken, taken + 1);
      expect(
        f.history.last,
        'POST /api/browser-history/typed {"url":"https://www.google.com/search?q=exa"}',
      );

      await type('exa');
      // Below the example.com site row and its desk page.
      for (var i = 0; i < 3; i++) {
        await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
      }
      await submit(tester);
      expect(page.navigated.last, 'https://news.example/');

      // Typing again returns the highlight to the typed text.
      await type('exa');
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
      await type('exam');
      await submit(tester);
      expect(page.navigated.last, 'exam');

      // A slow answer for older text never replaces the newer one, and Enter
      // opens the text in the field while the earlier list is still shown.
      f.holdHistory['e'] = Completer();
      await type('e');
      await type('ne');
      expect(find.text('News'), findsOneWidget);
      f.holdHistory['e']!.complete();
      await tester.pumpAndSettle();
      expect(find.text('Desk'), findsNothing);
      f.holdHistory['new'] = Completer();
      await type('new');
      await submit(tester);
      expect(page.navigated.last, 'new');
      f.holdHistory['new']!.complete();
      await tester.pumpAndSettle();
      expect(find.text('News'), findsNothing);

      await type('ne');
      await tester.tap(find.text('News'));
      await tester.pumpAndSettle();
      expect(page.navigated.last, 'https://news.example/');

      // An older backend without history lists no pages.
      f.historyPages = null;
      await type('desk');
      expect(find.text('Desk'), findsNothing);

      expect(
        f.w.recorder.events.where((e) => '${e['path']}'.contains('history')),
        isEmpty,
      );
      f.w.recorder.stop();
      await tester.pumpWidget(const SizedBox());
    },
  );

  test('inline completion continues the typed text with the best address', () {
    expect(inlineCompletion('you', 'https://www.youtube.com/'), 'youtube.com');
    expect(inlineCompletion('YOU', 'https://www.youtube.com/'), 'YOUtube.com');
    expect(
      inlineCompletion('www.you', 'https://youtube.com/'),
      'www.youtube.com',
    );
    expect(
      inlineCompletion('HTTPS://you', 'http://www.YouTube.com/watch?v=1'),
      'HTTPS://youTube.com/watch?v=1',
    );
    expect(inlineCompletion('ex', 'https://example.com/a/'), 'example.com/a/');
    expect(inlineCompletion('tube', 'https://youtube.com/'), isNull);
    expect(inlineCompletion('youtube.com', 'https://youtube.com/'), isNull);
    expect(inlineCompletion('www.', 'https://www.youtube.com/'), isNull);
  });

  testWidgets(
    'the best visited page fills in after the typed text; Esc removes it, '
    'and a second Esc closes the box',
    (tester) async {
      final f = Fixture()
        ..historyPages = [
          {'url': 'http://www.example.com/', 'title': ''},
          {'url': 'https://example.com/desk', 'title': 'Desk'},
        ];
      await f.w.start();
      await f.w.openApp(f.w.apps[0]);
      final page = f.pages.single;
      wide(tester);
      await tester.pumpWidget(
        RelayApp(workspace: f.w, saveDraft: (_) async {}),
      );
      await tester.pumpAndSettle();
      Future<void> editAddress() =>
          pressCommand(tester, LogicalKeyboardKey.keyL);
      await editAddress();
      final field = tester.widget<TextField>(toolbarField).controller!;
      TextEditingValue shown(String text, [int? typed]) => TextEditingValue(
        text: text,
        selection: TextSelection(
          baseOffset: typed ?? text.length,
          extentOffset: text.length,
        ),
      );
      Future<void> edit(TextEditingValue value) async {
        tester.testTextInput.updateEditingValue(value);
        await tester.pumpAndSettle();
      }

      Future<void> key(LogicalKeyboardKey key) async {
        await tester.sendKeyEvent(key);
        await tester.pumpAndSettle();
      }

      // A paste fills nothing in; the next typed character fills in the best
      // page after the typed text, asking for nothing more.
      await edit(shown(''));
      await edit(shown('exa'));
      expect(field.value, shown('exa'));
      expect(find.text('Desk'), findsOneWidget);
      await edit(shown('exam'));
      expect(field.value, shown('example.com', 4));
      expect(f.history, ['suggest exa', 'suggest exam']);
      // Typing what is filled in next keeps the fill-in at once.
      await edit(shown('examp'));
      expect(field.value, shown('example.com', 5));
      expect(f.history, ['suggest exa', 'suggest exam', 'suggest examp']);
      // Deleting removes the fill-in and fills nothing in again.
      await key(LogicalKeyboardKey.backspace);
      expect(field.value, shown('examp'));
      await key(LogicalKeyboardKey.backspace);
      expect(field.value, shown('exam'));
      await edit(shown('examp'));
      expect(field.value, shown('example.com', 5));
      await key(LogicalKeyboardKey.escape);
      expect(field.value, shown('examp'));
      expect(find.text('Desk'), findsOneWidget);
      await key(LogicalKeyboardKey.escape);
      expect(toolbarField, findsNothing);

      // Enter opens the filled-in page's own URL, not the shown text, also
      // once the caret has accepted the fill-in.
      await editAddress();
      await edit(shown('e'));
      expect(field.value, shown('example.com', 1));
      await submit(tester);
      expect(page.navigated, ['http://www.example.com/']);
      expect(
        f.history.last,
        'POST /api/browser-history/typed {"url":"http://www.example.com/"}',
      );
      await editAddress();
      await edit(shown('e'));
      await key(LogicalKeyboardKey.arrowRight);
      expect(field.value, shown('example.com'));
      await submit(tester);
      expect(page.navigated, List.filled(2, 'http://www.example.com/'));
      // With nothing filled in, as after a paste, Enter opens the text as is.
      await editAddress();
      await edit(shown('exa'));
      expect(field.value, shown('exa'));
      await submit(tester);
      expect(page.navigated.last, 'exa');

      // An answer fills nothing in once the text or caret has moved on.
      await editAddress();
      f.holdHistory['e'] = Completer();
      f.holdHistory['ex'] = Completer();
      await edit(shown('e'));
      await edit(shown('ex'));
      await edit(shown('ex?'));
      f.holdHistory['e']!.complete();
      f.holdHistory['ex']!.complete();
      await tester.pumpAndSettle();
      expect(field.value, shown('ex?'));
      f.holdHistory['exa'] = Completer();
      await edit(shown('exa'));
      await key(LogicalKeyboardKey.arrowLeft);
      f.holdHistory['exa']!.complete();
      await tester.pumpAndSettle();
      expect(field.text, 'exa');
      expect(field.selection, const TextSelection.collapsed(offset: 2));

      // Nothing fills in while an input method is composing.
      await edit(shown(''));
      const composing = TextEditingValue(
        text: 'exa',
        selection: TextSelection.collapsed(offset: 3),
        composing: TextRange(start: 0, end: 3),
      );
      await edit(composing);
      expect(field.value, composing);
      await edit(shown('exa'));
      expect(field.value, shown('example.com', 3));
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'every edit returns the keys to the text, typing what is filled in too',
    (tester) async {
      final f = Fixture()
        ..historyPages = [
          {'url': 'http://www.example.com/', 'title': ''},
          {'url': 'https://example.com/desk', 'title': 'Desk'},
        ];
      await f.w.start();
      await f.w.openApp(f.w.apps[0]);
      wide(tester);
      await tester.pumpWidget(
        RelayApp(workspace: f.w, saveDraft: (_) async {}),
      );
      await tester.pumpAndSettle();
      await openToolbarSearch(tester);
      final field = tester.widget<TextField>(toolbarField).controller!;
      TextEditingValue shown(String text, [int? typed]) => TextEditingValue(
        text: text,
        selection: TextSelection(
          baseOffset: typed ?? text.length,
          extentOffset: text.length,
        ),
      );
      Future<void> edit(TextEditingValue value) async {
        tester.testTextInput.updateEditingValue(value);
        await tester.pumpAndSettle();
      }

      bool siteHighlighted() => tester
          .widget<ListTile>(
            find.widgetWithText(ListTile, 'http://www.example.com/'),
          )
          .selected;

      await edit(shown('exa'));
      await edit(shown('exam'));
      expect(field.value, shown('example.com', 4));
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
      await tester.pumpAndSettle();
      expect(siteHighlighted(), isTrue);
      await edit(shown('examp'));
      expect(field.value, shown('example.com', 5));
      expect(find.text('Desk'), findsOneWidget);
      expect(siteHighlighted(), isFalse);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'with an app tab selected the box opens empty from Ctrl+L too, and a '
    'typed address opens in a new Browser tab',
    (tester) async {
      final f = Fixture();
      await f.w.start();
      final room = await f.w.openApp(f.w.apps[1]);
      wide(tester);
      await tester.pumpWidget(
        RelayApp(workspace: f.w, saveDraft: (_) async {}),
      );
      await tester.pumpAndSettle();
      await pressCommand(tester, LogicalKeyboardKey.keyL);
      expect(tester.widget<TextField>(toolbarField).controller!.text, '');
      await tester.enterText(toolbarField, 'example.org');
      await tester.pumpAndSettle();
      await submit(tester);
      final browser = f.w.active!;
      expect((browser == room, browser.isBrowser), (false, true));
      expect((browser.page! as FakePage).navigated, ['example.org']);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'with Ctrl (Cmd on the Mac) held, Enter or a click opens the typed text, '
    'a visited page or a Browser tab\'s page in a new Browser tab, shown in '
    'front; an app\'s tab still switches',
    (tester) async {
      SharedPreferences.setMockInitialValues({});
      final f = Fixture()
        ..historyPages = [
          {'url': 'https://news.example/', 'title': 'News'},
        ];
      await f.w.start();
      final first = await f.w.openApp(f.w.apps[0]);
      wide(tester);
      final tabs = TabSearch(
        f.w.api,
        pause: const Duration(days: 1),
        picks: TabPicks(await SharedPreferences.getInstance()),
      );
      await tester.pumpWidget(
        RelayApp(workspace: f.w, saveDraft: (_) async {}, tabSearch: tabs),
      );
      await tester.pumpAndSettle();
      final command = defaultTargetPlatform == TargetPlatform.macOS
          ? LogicalKeyboardKey.metaLeft
          : LogicalKeyboardKey.controlLeft;
      Future<void> type(String text) async {
        f.w.select(first);
        await openToolbarSearch(tester);
        await tester.enterText(toolbarField, text);
        await tester.pumpAndSettle();
      }

      await type('exa');
      await tester.sendKeyDownEvent(command);
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.sendKeyUpEvent(command);
      await tester.pumpAndSettle();
      final typed = f.w.active!;
      expect(
        (f.w.tabs.length, typed == first, typed.isBrowser),
        (2, false, true),
      );
      expect((typed.page! as FakePage).navigated, ['exa']);
      expect((first.page! as FakePage).navigated, isEmpty);
      expect(toolbarField, findsNothing);

      await type('ne');
      await tester.sendKeyDownEvent(command);
      await tester.tap(find.text('News'));
      await tester.sendKeyUpEvent(command);
      await tester.pumpAndSettle();
      final picked = f.w.active!;
      expect((f.w.tabs.length, picked == first), (3, false));
      expect((picked.page! as FakePage).navigated, ['https://news.example/']);
      expect((first.page! as FakePage).navigated, isEmpty);

      Future<void> commandEnter({bool down = false}) async {
        if (down) await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
        await tester.sendKeyDownEvent(command);
        await tester.sendKeyEvent(LogicalKeyboardKey.enter);
        await tester.sendKeyUpEvent(command);
        await tester.pumpAndSettle();
      }

      Future<void> commandClickTab() async {
        await tester.sendKeyDownEvent(command);
        await tester.tap(find.widgetWithText(TabResultTile, 'News today'));
        await tester.sendKeyUpEvent(command);
        await tester.pumpAndSettle();
      }

      // The top row, which would switch to the tab, a highlighted tab row,
      // and a click on the tab row.
      (picked.page! as FakePage).title = 'News today';
      for (final (count, open) in <(int, Future<void> Function())>[
        (4, commandEnter),
        (5, () => commandEnter(down: true)),
        (6, commandClickTab),
      ]) {
        await type('News');
        await open();
        final copy = f.w.active!;
        expect((f.w.tabs.length, copy == picked), (count, false));
        expect((copy.page! as FakePage).navigated, [picked.address]);
      }

      final research = await f.w.openApp(f.w.apps[2]);
      await type('Research');
      await commandEnter();
      expect((f.w.tabs.length, f.w.active), (7, research));
      await tester.pumpWidget(const SizedBox());
    },
    variant: TargetPlatformVariant({
      TargetPlatform.windows,
      TargetPlatform.macOS,
    }),
  );

  testWidgets(
    'the picture of the tab Enter or the highlight would show stands beside '
    'the list, on the side with more room, and the highlight follows the keys '
    'and the moving mouse',
    (tester) async {
      final tabs = TabSearch(
        TabSearchRelay().api,
        pause: const Duration(days: 1),
      );
      addTearDown(tabs.dispose);
      final listed = [
        browserTab('a', 'Chicken curry', 'https://food.test/a'),
        browserTab('b', 'Thai curry', 'https://food.test/b'),
      ];
      for (final (i, tab) in listed.indexed) {
        (tab.page as FakePage).picture = (
          jpeg: Uint8List.fromList([i]),
          password: false,
        );
      }
      tabs.follow(listed);
      final f = Fixture();
      addTearDown(f.w.dispose);
      final search = ToolbarSearch(
        f.w,
        tabs: tabs,
        onSwitch: (_) {},
        onOpenApp: (_) {},
      );
      addTearDown(search.dispose);
      final folder = Directory.systemTemp.createTempSync('tab-pictures');
      addTearDown(() => folder.deleteSync(recursive: true));
      final pictures = (await tester.runAsync(
        () => TabPictures.open(f.w, folder),
      ))!;
      addTearDown(pictures.dispose);
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(1200, 800);
      addTearDown(tester.view.reset);
      List<int>? shown() =>
          switch (tester.widgetList<Image>(find.byType(Image))) {
            final images when images.length == 1 =>
              (images.single.image as MemoryImage).bytes,
            _ => null,
          };
      Future<void> rest() async {
        await tester.pump(const Duration(milliseconds: 200));
        await tester.pump();
      }

      for (final side in const [Alignment.topLeft, Alignment.topRight]) {
        await tester.pumpWidget(_alone(search, side: side, pictures: pictures));
        await openToolbarSearch(tester);
        await tester.enterText(toolbarField, 'Thai');
        await tester.pump();
        expect(shown(), isNull, reason: 'Captured once the highlight rests.');
        await rest();
        expect(shown(), [1]);
        final list = tester.getRect(find.byType(ToolbarSearchList));
        final picture = tester.getRect(find.byType(TabPicture));
        final where = '$side: list $list, picture $picture';
        expect(
          const Offset(0, 0) & const Size(1200, 800),
          predicate<Rect>((window) => window.intersect(picture) == picture),
          reason: 'Inside the window; $where',
        );
        final room = side == Alignment.topLeft ? 1200 - list.right : list.left;
        expect(
          side == Alignment.topLeft
              ? picture.left > list.right
              : picture.right < list.left,
          isTrue,
          reason: where,
        );
        expect(picture.width, greaterThan(room / 2), reason: where);

        await tester.enterText(toolbarField, 'curry');
        await rest();
        expect(shown(), isNull, reason: 'Enter opens the text.');
        await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
        await tester.pump();
        await rest();
        expect(shown(), [listed.indexOf(tabs.results.first)]);

        Finder row(String title) => find.descendant(
          of: find.byType(ToolbarSearchList),
          matching: find.widgetWithText(ListTile, title),
        );
        List<String> highlighted() => [
          for (final tile in tester.widgetList<ListTile>(find.byType(ListTile)))
            if (tile.selected) (tile.title! as Text).data!,
        ];
        final [first, second] = tabs.results;
        final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
        await mouse.addPointer(location: Offset.zero);
        await mouse.moveTo(tester.getCenter(row(second.title)));
        await tester.pump();
        await rest();
        expect(highlighted(), [second.title]);
        expect(shown(), [listed.indexOf(second)]);
        await tester.sendKeyEvent(LogicalKeyboardKey.arrowUp);
        await tester.pump();
        await rest();
        expect(highlighted(), [first.title], reason: 'The mouse lies still.');
        expect(shown(), [listed.indexOf(first)]);
        await mouse.moveTo(tester.getCenter(row('curry')));
        await tester.pump();
        await rest();
        expect(highlighted(), ['curry']);
        expect(shown(), isNull);

        await mouse.moveTo(tester.getCenter(row(second.title)));
        await tester.sendKeyEvent(LogicalKeyboardKey.escape);
        await tester.pumpAndSettle();
        await openToolbarSearch(tester);
        await tester.enterText(toolbarField, 'curry');
        await tester.pump();
        await rest();
        expect(highlighted(), [
          'curry',
        ], reason: 'A list that opens under the still mouse keeps Enter.');
        await mouse.removePointer();
        await tester.sendKeyEvent(LogicalKeyboardKey.escape);
        await tester.pumpAndSettle();
      }
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('the list stays inside the window wherever the field is', (
    tester,
  ) async {
    final tabs = TabSearch(
      TabSearchRelay().api,
      pause: const Duration(days: 1),
    );
    addTearDown(tabs.dispose);
    tabs.follow([browserTab('a', 'Chicken curry', 'https://food.test/a')]);
    final f = Fixture();
    addTearDown(f.w.dispose);
    final search = ToolbarSearch(
      f.w,
      tabs: tabs,
      onSwitch: (_) {},
      onOpenApp: (_) {},
    );
    addTearDown(search.dispose);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    // A phone, and a Mac window with the field at the toolbar's left.
    for (final window in const [Size(360, 640), Size(1200, 800)]) {
      tester.view.physicalSize = window;
      for (final side in const [Alignment.topLeft, Alignment.topRight]) {
        await tester.pumpWidget(_alone(search, side: side));
        await openToolbarSearch(tester);
        await tester.enterText(toolbarField, 'curry');
        await tester.pump();
        final list = tester.getRect(find.byType(ToolbarSearchList));
        final where = '$window, $side: $list';
        expect(list.left, greaterThanOrEqualTo(0), reason: where);
        expect(list.right, lessThanOrEqualTo(window.width), reason: where);
        await tester.sendKeyEvent(LogicalKeyboardKey.escape);
        await tester.pumpAndSettle();
      }
    }
    await tester.pumpWidget(const SizedBox());
  });
}

void wide(WidgetTester tester) {
  tester.view.physicalSize = const Size(1400, 800);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
}

Future<void> submit(WidgetTester tester) async {
  await tester.testTextInput.receiveAction(TextInputAction.done);
  await tester.pumpAndSettle();
}

/// The toolbar's search in the desktop bar's place for it.
Widget _toolbar(ToolbarSearch search, {TabPictures? pictures}) =>
    ToolbarSearchField(search, pictures: pictures);

/// The toolbar's search alone in a window, its field at [side].
Widget _alone(
  ToolbarSearch search, {
  required Alignment side,
  TabPictures? pictures,
}) => MaterialApp(
  home: Scaffold(
    body: Align(
      alignment: side,
      child: SizedBox(
        width: 420,
        height: 48,
        child: _toolbar(search, pictures: pictures),
      ),
    ),
  ),
);
