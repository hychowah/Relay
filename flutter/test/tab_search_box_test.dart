import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/split_layout.dart';
import 'package:relay_flutter/tab_pictures.dart';
import 'package:relay_flutter/tab_search.dart';
import 'package:relay_flutter/tab_search_box.dart';
import 'package:relay_flutter/workspace.dart';

import 'support/browser_tab.dart';
import 'support/fake_page.dart';
import 'support/fixture.dart';
import 'support/tab_search_relay.dart';

void main() {
  testWidgets(
    "a pane's search keeps the highlight on the tab the user moved it to "
    'when meaning answers',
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
      search.show(InPane(_pane, const []));
      final picked = <String>[];
      await tester.pumpWidget(
        _paneSearch(search, onPick: (tab) => picked.add(tab.id)),
      );
      await tester.pump();
      String highlighted() => tester
          .widgetList<ListTile>(find.byType(ListTile))
          .firstWhere((tile) => tile.selected)
          .title
          .toString();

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

  testWidgets("a pane's search shows the picture of the tab the keys or the "
      'mouse highlight', (tester) async {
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
    search.show(InPane(_pane, const []));
    final picked = <String>[];
    await tester.pumpWidget(
      _paneSearch(
        search,
        onPick: (tab) => picked.add(tab.id),
        pictures: pictures,
      ),
    );
    List<int>? shown() =>
        switch (tester.widgetList<Image>(find.byType(Image))) {
          final images when images.length == 1 =>
            (images.single.image as MemoryImage).bytes,
          _ => null,
        };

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

    final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
    await mouse.addPointer(location: Offset.zero);
    addTearDown(mouse.removePointer);
    await mouse.moveTo(tester.getCenter(find.text('Chicken curry')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 200));
    await tester.pump();
    expect(shown(), [0]);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pump();
    expect(picked, ['a']);
    await tester.pumpWidget(const SizedBox());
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

/// The pane whose search lists the tabs.
final _pane = browserTab('pane', 'Pane', 'https://pane.test/');

/// A split pane's open [search], alone in a window.
Widget _paneSearch(
  TabSearch search, {
  required ValueChanged<WorkspaceTab> onPick,
  TabPictures? pictures,
}) => MaterialApp(
  home: Scaffold(
    body: Align(
      alignment: Alignment.topLeft,
      child: SizedBox(
        width: 300,
        child: TabSearchBox(
          search,
          hint: 'Search tabs to show here',
          onPick: onPick,
          pictures: pictures,
        ),
      ),
    ),
  ),
);
