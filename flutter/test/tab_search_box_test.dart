import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/split_layout.dart';
import 'package:relay_flutter/tab_picks.dart';
import 'package:relay_flutter/tab_pictures.dart';
import 'package:relay_flutter/tab_search.dart';
import 'package:relay_flutter/tab_search_box.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/browser_tab.dart';
import 'support/fake_page.dart';
import 'support/fixture.dart';
import 'support/tab_search_relay.dart';

void main() {
  testWidgets(
    'the Relay mark opens a field whose results pick a tab, which comes '
    'first for that text next time, and Esc closes it',
    (tester) async {
      SharedPreferences.setMockInitialValues({});
      final search = TabSearch(
        TabSearchRelay().api,
        pause: const Duration(days: 1),
        picks: TabPicks(await SharedPreferences.getInstance()),
      );
      final tabs = [
        browserTab('a', 'Chicken curry', 'https://food.test/a'),
        browserTab('b', 'Thai curry', 'https://thai.test/b'),
      ];
      search.follow(tabs);
      final picked = <String>[];
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            appBar: AppBar(
              actions: [
                TabSearchField(
                  search,
                  onSelect: (tab) => picked.add(tab.id),
                  child: const Text('Relay'),
                ),
              ],
            ),
          ),
        ),
      );

      await tester.tap(find.byTooltip('Search tabs'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), 'curry');
      await tester.pump();
      expect(find.text('Thai curry'), findsOneWidget);
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(picked, ['b']);
      expect(search.open, isFalse);
      expect(find.byType(TextField), findsNothing);

      await tester.tap(find.byTooltip('Search tabs'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), 'curry');
      await tester.pump();
      expect(search.results.first.id, 'b');
      await tester.tap(find.text('Chicken curry'));
      await tester.pumpAndSettle();
      expect(picked, ['b', 'a']);

      await tester.tap(find.byTooltip('Search tabs'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), 'curry');
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      expect(search.open, isFalse);
      expect(search.query, '');
      expect(find.text('Thai curry'), findsNothing);
      search.dispose();
    },
  );

  testWidgets(
    'Ctrl+Shift+F, or Cmd+Shift+F on the Mac, takes the keyboard from '
    'another field to the search',
    (tester) async {
      final search = TabSearch(
        TabSearchRelay().api,
        pause: const Duration(days: 1),
      );
      search.follow([browserTab('a', 'Chicken curry', 'https://food.test/a')]);
      final chat = FocusNode();
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            appBar: AppBar(
              actions: [
                TabSearchField(
                  search,
                  onSelect: (_) {},
                  child: const Text('Relay'),
                ),
              ],
            ),
            body: TextField(focusNode: chat),
          ),
        ),
      );
      chat.requestFocus();
      await tester.pump();

      Future<void> pressWith(LogicalKeyboardKey modifier) async {
        await tester.sendKeyDownEvent(modifier);
        await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
        await tester.sendKeyEvent(LogicalKeyboardKey.keyF);
        await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
        await tester.sendKeyUpEvent(modifier);
        await tester.pumpAndSettle();
      }

      final mac = defaultTargetPlatform == TargetPlatform.macOS;
      // The other platform's shortcut leaves the search closed.
      await pressWith(
        mac ? LogicalKeyboardKey.controlLeft : LogicalKeyboardKey.metaLeft,
      );
      expect(search.open, isFalse);
      await pressWith(
        mac ? LogicalKeyboardKey.metaLeft : LogicalKeyboardKey.controlLeft,
      );
      expect(search.open, isTrue);
      expect(chat.hasFocus, isFalse);
      // Typed text goes where the keyboard is, without a tap.
      tester.testTextInput.enterText('curry');
      await tester.pump();
      expect(find.text('Chicken curry'), findsOneWidget);
      chat.dispose();
      search.dispose();
    },
    variant: TargetPlatformVariant({
      TargetPlatform.windows,
      TargetPlatform.macOS,
    }),
  );

  testWidgets(
    'the highlight stays on the tab the user moved it to when meaning answers',
    (tester) async {
      final relay = TabSearchRelay()
        ..scores = {'spice': .9}
        ..hold = Completer();
      final search = TabSearch(relay.api, pause: Duration.zero);
      final tabs = [
        browserTab('spice', 'Spice market', 'https://food.test/s'),
        browserTab('a', 'Chicken curry', 'https://food.test/a'),
        browserTab('b', 'Thai curry', 'https://food.test/b'),
      ];
      search.follow(tabs);
      for (final tab in tabs) {
        readTabPage(search, tab, 'Dinner');
      }
      final picked = <String>[];
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            appBar: AppBar(
              actions: [
                TabSearchField(
                  search,
                  onSelect: (tab) => picked.add(tab.id),
                  child: const Text('Relay'),
                ),
              ],
            ),
          ),
        ),
      );
      String highlighted() => tester
          .widgetList<ListTile>(find.byType(ListTile))
          .firstWhere((tile) => tile.selected)
          .title
          .toString();

      await tester.tap(find.byTooltip('Search tabs'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), 'curry');
      await tester.pump();
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
      await tester.pump();
      expect(highlighted(), contains('Thai curry'));
      relay.hold!.complete();
      await tester.pump();
      await tester.pump();
      expect(resultTitles(search), [
        'Spice market',
        'Chicken curry',
        'Thai curry',
      ]);
      expect(highlighted(), contains('Thai curry'));
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(picked, ['b']);
      search.dispose();
    },
  );

  testWidgets('the highlighted result shows its tab\'s picture', (
    tester,
  ) async {
    final search = TabSearch(
      TabSearchRelay().api,
      pause: const Duration(days: 1),
    );
    addTearDown(search.dispose);
    final tabs = [
      browserTab('a', 'Chicken curry', 'https://food.test/a'),
      browserTab('b', 'Thai curry', 'https://food.test/b'),
    ];
    for (final (i, tab) in tabs.indexed) {
      (tab.page as FakePage).picture = (
        jpeg: Uint8List.fromList([i]),
        password: false,
      );
    }
    search.follow(tabs);
    final f = Fixture();
    addTearDown(f.w.dispose);
    final folder = Directory.systemTemp.createTempSync('tab-pictures');
    addTearDown(() => folder.deleteSync(recursive: true));
    final pictures = (await tester.runAsync(
      () => TabPictures.open(f.w, folder),
    ))!;
    addTearDown(pictures.dispose);
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          appBar: AppBar(
            actions: [
              TabSearchField(
                search,
                onSelect: (_) {},
                pictures: pictures,
                child: const Text('Relay'),
              ),
            ],
          ),
        ),
      ),
    );
    List<int>? shown() =>
        switch (tester.widgetList<Image>(find.byType(Image))) {
          final images when images.length == 1 =>
            (images.single.image as MemoryImage).bytes,
          _ => null,
        };

    await tester.tap(find.byTooltip('Search tabs'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'curry');
    await tester.pump();
    expect(shown(), isNull, reason: 'Captured once the highlight rests.');
    await tester.pump(const Duration(milliseconds: 200));
    await tester.pump();
    expect(shown(), [0]);
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 200));
    await tester.pump();
    expect(shown(), [1]);
    expect([for (final tab in tabs) (tab.page as FakePage).previews], [1, 1]);
  });

  testWidgets('the picture shows beside the list, on the side with more room', (
    tester,
  ) async {
    final search = TabSearch(
      TabSearchRelay().api,
      pause: const Duration(days: 1),
    );
    addTearDown(search.dispose);
    final tab = browserTab('a', 'Chicken curry', 'https://food.test/a');
    (tab.page as FakePage).picture = (
      jpeg: Uint8List.fromList([0]),
      password: false,
    );
    search.follow([tab]);
    final f = Fixture();
    addTearDown(f.w.dispose);
    final folder = Directory.systemTemp.createTempSync('tab-pictures');
    addTearDown(() => folder.deleteSync(recursive: true));
    final pictures = (await tester.runAsync(
      () => TabPictures.open(f.w, folder),
    ))!;
    addTearDown(pictures.dispose);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1200, 800);
    addTearDown(tester.view.reset);
    for (final side in const [Alignment.topLeft, Alignment.topRight]) {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Align(
              alignment: side,
              child: TabSearchField(
                search,
                onSelect: (_) {},
                pictures: pictures,
                child: const Text('Relay'),
              ),
            ),
          ),
        ),
      );
      await tester.tap(find.byTooltip('Search tabs'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), 'curry');
      await tester.pump(const Duration(milliseconds: 200));
      await tester.pump();
      final list = tester.getRect(find.byType(ListView));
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
      search.hide();
      await tester.pumpAndSettle();
    }
  });

  testWidgets('the results stay inside the window wherever the field is', (
    tester,
  ) async {
    final search = TabSearch(
      TabSearchRelay().api,
      pause: const Duration(days: 1),
    );
    addTearDown(search.dispose);
    search.follow([browserTab('a', 'Chicken curry', 'https://food.test/a')]);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    // A phone, and a Mac window with the field at the toolbar's left.
    for (final window in const [Size(360, 640), Size(1200, 800)]) {
      tester.view.physicalSize = window;
      for (final side in const [Alignment.topLeft, Alignment.topRight]) {
        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: Align(
                alignment: side,
                child: TabSearchField(
                  search,
                  onSelect: (_) {},
                  child: const Text('Relay'),
                ),
              ),
            ),
          ),
        );
        await tester.tap(find.byTooltip('Search tabs'));
        await tester.pumpAndSettle();
        await tester.enterText(find.byType(TextField), 'curry');
        await tester.pump();
        final list = tester.getRect(find.byType(ListView));
        final where = '$window, $side: $list';
        expect(list.left, greaterThanOrEqualTo(0), reason: where);
        expect(list.right, lessThanOrEqualTo(window.width), reason: where);
        search.hide();
        await tester.pumpAndSettle();
      }
    }
  });

  testWidgets("a lower split pane's search lists its tabs below its field", (
    tester,
  ) async {
    final f = Fixture();
    await f.w.start();
    final research = await f.w.openApp(f.w.apps[2]);
    final room = await f.w.openApp(f.w.apps[1]);
    f.w.dropInSplit(room, research, SplitSide.bottom);
    tester.view.physicalSize = const Size(1400, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      RelayApp(
        workspace: f.w,
        saveDraft: (_) async {},
        tabSearch: TabSearch(f.w.api),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(
      find.descendant(
        of: find.byKey(ValueKey('pane-buttons-${room.id}')),
        matching: find.byTooltip('Show another tab here'),
      ),
    );
    await tester.pumpAndSettle();
    final field = tester.getRect(
      find.descendant(
        of: find.byKey(ValueKey('pane-search-${room.id}')),
        matching: find.byType(TextField),
      ),
    );
    expect(field.center.dy, greaterThan(400));
    expect(
      tester.getRect(find.byType(ListView)).top,
      greaterThan(field.bottom),
    );
    await tester.pumpWidget(const SizedBox());
  });
}
