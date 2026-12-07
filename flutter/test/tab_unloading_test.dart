import 'dart:async';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/page_surface.dart';
import 'package:relay_flutter/split_layout.dart';
import 'package:relay_flutter/tab_memory.dart';
import 'package:relay_flutter/tab_unloading.dart';
import 'package:relay_flutter/workspace.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/fake_page.dart';
import 'support/fixture.dart';

/// Tab unloading for [f]'s workspace, with [saved] as this device's saved
/// settings; disposed before the workspace.
Future<TabUnloading> unloading(
  Fixture f, {
  Map<String, Object> saved = const {},
  Future<MemoryReading> Function(Iterable<PageSurface>)? readMemory,
  Future<void> Function(WorkspaceTab)? beforeUnload,
}) async {
  SharedPreferences.setMockInitialValues(saved);
  final unloading = TabUnloading(
    f.w,
    await SharedPreferences.getInstance(),
    readMemory: readMemory,
    beforeUnload: beforeUnload,
  );
  addTearDown(unloading.dispose);
  return unloading;
}

List<bool> loaded(List<WorkspaceTab> tabs) => [
  for (final tab in tabs) tab.page != null,
];

void main() {
  testWidgets('a Browser tab off screen for 30 minutes unloads until shown', (
    tester,
  ) async {
    final f = Fixture();
    addTearDown(f.w.dispose);
    await unloading(f);
    await f.w.loadConfig();
    final reading = await f.w.openApp(f.w.apps[0]);
    final listening = await f.w.openApp(f.w.apps[0]);
    (listening.page as FakePage).sound = true;
    final room = await f.w.openApp(f.w.apps[1]);
    final icon = Uint8List(1);
    final first = reading.page as FakePage..icon = icon;

    await tester.pump(const Duration(minutes: 29));
    expect(reading.page, same(first));
    await tester.pump(const Duration(minutes: 2));
    expect((reading.page, first.disposed), (null, true));
    expect(reading.unloaded?.url, 'https://example.com/desk');
    expect(reading.title, 'Browser');
    expect(reading.icon, same(icon));
    expect(listening.page, isNotNull, reason: 'It plays sound.');
    expect(room.page, isNotNull, reason: 'App tabs stay loaded.');
    expect(f.w.session()['tabs'][0]['url'], 'https://example.com/desk');

    // A tab that plays for almost an hour counts its time from when it falls
    // silent.
    await tester.pump(const Duration(minutes: 28));
    expect(listening.page, isNotNull);
    (listening.page as FakePage).sound = false;
    await tester.pump(const Duration(minutes: 2));
    expect(listening.page, isNotNull);

    // The agent reads it off screen; it unloads again, and a click loads it.
    await f.w.browserTab(reading.id);
    expect(f.w.active, same(room));
    expect((reading.page as FakePage).navigated, [
      'restore https://example.com/desk',
    ]);
    await tester.pump(const Duration(minutes: 31));
    expect(reading.page, isNull);
    f.w.select(reading);
    await tester.pump();
    expect((reading.page as FakePage).navigated, [
      'restore https://example.com/desk',
    ]);
    // Shown, it stays loaded.
    await tester.pump(const Duration(minutes: 40));
    expect(reading.page, isNotNull);
    expect(room.page, isNotNull);
    expect(listening.page, isNull);
  });
  testWidgets('past the tab limit the tab used longest ago unloads', (
    tester,
  ) async {
    final f = Fixture();
    addTearDown(f.w.dispose);
    await unloading(f, saved: {'maxLoadedTabs': 1});
    await f.w.loadConfig();
    final first = await f.w.openApp(f.w.apps[0]);
    final second = await f.w.openApp(f.w.apps[0]);
    await tester.pump();
    expect(loaded([first, second]), [false, true]);
    expect(first.unloaded?.url, 'https://example.com/desk');

    // Every pane of the split on screen stays loaded, past the limit.
    f.w.dropInSplit(first, second, SplitSide.left);
    await tester.pump();
    expect(loaded([first, second]), [true, true]);

    // A tab playing sound stays loaded until it falls silent.
    (first.page as FakePage).sound = true;
    final room = await f.w.openApp(f.w.apps[1]);
    await tester.pump();
    expect(loaded([first, second, room]), [true, false, true]);
    (first.page as FakePage).sound = false;
    f.w.changed();
    await tester.pump();
    expect(first.page, isNull);

    // A tab left while its page still loads unloads once it has loaded.
    final hold = f.holdPages = Completer<void>();
    final opening = f.w.openApp(f.w.apps[0]);
    await tester.pump();
    final third = f.w.active!;
    f.w.select(room);
    await tester.pump();
    expect(loaded([third, room]), [true, true]);
    hold.complete();
    await opening;
    await tester.pump();
    expect(loaded([third, room]), [false, true]);
  });
  testWidgets('past the memory limit, a shared process counts once', (
    tester,
  ) async {
    final f = Fixture();
    addTearDown(f.w.dispose);
    await f.w.loadConfig();
    final first = await f.w.openApp(f.w.apps[0]);
    final second = await f.w.openApp(f.w.apps[0]);
    final room = await f.w.openApp(f.w.apps[1]);
    final memory = {
      first.page!: (process: 1, bytes: 200 << 20),
      second.page!: (process: 1, bytes: 200 << 20),
      room.page!: (process: 2, bytes: 150 << 20),
    };
    final limits = await unloading(
      f,
      saved: {'maxTabMemoryMB': 400},
      readMemory: (pages) async =>
          (app: 0, pages: {for (final page in pages) page: memory[page]!}),
    );
    await tester.pump(const Duration(seconds: 10));
    expect(loaded([first, second, room]), [true, true, true]);

    // Unloading the first tab alone frees nothing its neighbour still uses.
    await limits.setLimits((tabs: null, megabytes: 300));
    await tester.pump();
    expect(loaded([first, second, room]), [false, false, true]);
  });
  testWidgets('without a memory reading only the tab limit applies', (
    tester,
  ) async {
    final f = Fixture();
    addTearDown(f.w.dispose);
    final limits = await unloading(f, saved: {'maxTabMemoryMB': 1});
    await f.w.loadConfig();
    final first = await f.w.openApp(f.w.apps[0]);
    await f.w.openApp(f.w.apps[1]);
    await tester.pump(const Duration(seconds: 30));
    expect(limits.readsMemory, isFalse);
    expect(first.page, isNotNull);
  });
  testWidgets('an unloaded app tab opens its view again; a shown tab stays', (
    tester,
  ) async {
    final f = Fixture();
    addTearDown(f.w.dispose);
    await f.w.loadConfig();
    final room = await f.w.openApp(f.w.apps[1]);
    final report = await f.w.openSource(deskReport);
    expect(f.w.unload(report), isFalse, reason: 'It is on screen.');
    expect(f.w.unload(room), isTrue);
    expect(room.page, isNull);
    expect(room.unloaded?.view, {
      'viewId': 'room',
      'state': {'zone': 'work'},
    });
    f.w.select(room);
    await room.reloading;
    expect((room.page as FakePage).lastCommand!['intent']['state'], {
      'zone': 'work',
    });

    expect(f.w.unload(report), isTrue);
    expect(report.report, isNull);
    expect(report.unloaded?.source, deskReport);
    f.w.select(report);
    await report.reloading;
    expect(report.page, isNotNull);
    expect(report.report?['source'], deskReport);
  });
  testWidgets('a click in an app tab while its view reopens keeps the page', (
    tester,
  ) async {
    final f = Fixture();
    addTearDown(f.w.dispose);
    await f.w.loadConfig();
    final room = await f.w.openApp(f.w.apps[1]);
    await f.w.openApp(f.w.apps[0]);
    expect(f.w.unload(room), isTrue);
    f.holdPages = Completer<void>();
    f.w.select(room);
    await tester.pump();
    // The app answers stale when the user's own input comes first.
    (room.page as FakePage).result = {'status': 'stale'};
    f.holdPages!.complete();
    await room.reloading;
    expect(room.page, isNotNull);
    expect((room.unloaded, room.error), (null, null));
  });
  testWidgets('Tab limits saves both limits, and empty turns one off', (
    tester,
  ) async {
    final f = Fixture();
    addTearDown(f.w.dispose);
    final limits = await unloading(
      f,
      saved: {'maxLoadedTabs': 8},
      readMemory: (_) async =>
          (app: 0, pages: const <PageSurface, PageMemory>{}),
    );
    final prefs = await SharedPreferences.getInstance();
    await tester.pumpWidget(
      MaterialApp(home: Scaffold(body: TabLimitsDialog(limits))),
    );
    final fields = find.byType(TextField);
    expect(tester.widget<TextField>(fields.first).controller!.text, '8');
    await tester.enterText(fields.first, '');
    await tester.enterText(fields.last, '1.5');
    await tester.tap(find.text('Save'));
    await tester.pump();
    expect(limits.limits, (tabs: null, megabytes: 1536));
    expect(
      (prefs.getInt('maxLoadedTabs'), prefs.getInt('maxTabMemoryMB')),
      (null, 1536),
    );
  });

  testWidgets('a tab hears it will unload while it has its page, and one '
      'shown meanwhile stays', (tester) async {
    final f = Fixture();
    addTearDown(f.w.dispose);
    late final WorkspaceTab shownMeanwhile;
    final heard = <String, PageSurface?>{};
    await unloading(
      f,
      saved: {'maxLoadedTabs': 1},
      beforeUnload: (tab) async {
        heard[tab.id] = tab.page;
        if (tab == shownMeanwhile) f.w.select(tab);
      },
    );
    await f.w.loadConfig();
    final first = await f.w.openApp(f.w.apps[0]);
    final page = first.page;
    shownMeanwhile = await f.w.openApp(f.w.apps[0]);
    await f.w.openApp(f.w.apps[0]);
    await tester.pump();

    expect(heard[first.id], same(page));
    expect(heard[shownMeanwhile.id], same(shownMeanwhile.page));
    expect(first.page, isNull);
    expect(shownMeanwhile.page, isNotNull);
  });
}
