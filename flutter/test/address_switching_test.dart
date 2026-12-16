import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/address_switching.dart';
import 'package:relay_flutter/browser_route.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/tab_search.dart';
import 'package:relay_flutter/tab_unloading.dart';
import 'package:relay_flutter/toolbar_search_list.dart';
import 'package:relay_flutter/workspace_tabs.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/fake_page.dart';
import 'support/fixture.dart';
import 'support/toolbar_search.dart';

void main() {
  testWidgets(
    'address switching keeps tabs clickable while opening, reusing and closing pages',
    (tester) async {
      SharedPreferences.setMockInitialValues({});
      final prefs = await SharedPreferences.getInstance();
      final experiment = AddressSwitching(prefs);
      final f = Fixture();
      await f.w.start();
      final first = await f.w.openApp(f.w.apps.first);
      final page = first.page as FakePage;
      page.title = 'First report';
      page.url = 'https://example.org/report#first';
      tester.view.physicalSize = const Size(1280, 800);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await tester.pumpWidget(
        RelayApp(
          workspace: f.w,
          saveDraft: (_) async {},
          addressSwitching: experiment,
          tabSearch: TabSearch(f.w.api),
        ),
      );
      await tester.pumpAndSettle();
      Future<void> toggle() async {
        await tester.tap(find.byTooltip('Workspace menu'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Tabs'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Address switching (experimental)'));
        await tester.pumpAndSettle();
      }

      Future<void> enter(String text) async {
        await openToolbarSearch(tester);
        await tester.enterText(toolbarField, text);
        await tester.testTextInput.receiveAction(TextInputAction.done);
        await tester.pumpAndSettle();
      }

      expect(find.byType(WorkspaceTabs), findsOneWidget);
      await toggle();
      expect(find.byType(WorkspaceTabs), findsOneWidget);
      expect(AddressSwitching(prefs).on, isTrue);
      // The first destination from the Browser chooser uses its empty page.
      final blank = await f.w.openApp(f.w.apps.first);
      (blank.page as FakePage)
        ..url = 'about:blank'
        ..canGoBack = false;
      await tester.pumpAndSettle();
      await enter('https://example.org/fresh');
      expect(f.w.active, same(blank));
      f.w.closeTab(blank);
      f.w.select(first);
      await tester.pumpAndSettle();
      await enter('https://example.org/report#second');
      final second = f.w.active!;
      expect(second, isNot(first));
      expect((second.page as FakePage).navigated, [
        'https://example.org/report#second',
      ]);
      final count = f.w.tabs.length;
      Finder chip(String title) => find.descendant(
        of: find.byType(WorkspaceTabs),
        matching: find.text(title),
      );
      await tester.tap(chip(first.title));
      await tester.pumpAndSettle();
      expect(f.w.active, same(first));
      await tester.tap(chip(second.title));
      await tester.pumpAndSettle();
      expect(f.w.active, same(second));
      f.historyPages = [
        {
          'url': 'https://example.org/report#first-extra',
          'title': 'Older visit',
        },
      ];
      await openToolbarSearch(tester);
      await tester.enterText(toolbarField, 'example.org/report#firs');
      await tester.pumpAndSettle();
      const exact = 'example.org/report#first';
      tester.testTextInput.updateEditingValue(
        TextEditingValue(
          text: exact,
          selection: TextSelection.collapsed(offset: exact.length),
        ),
      );
      await tester.pumpAndSettle();
      expect(tester.widget<TextField>(toolbarField).controller!.text, exact);
      await tester.testTextInput.receiveAction(TextInputAction.done);
      await tester.pumpAndSettle();
      expect(f.w.active, first);
      expect(first.page, same(page));
      expect(page.navigated, isEmpty);
      expect(f.w.tabs.length, count);

      // The native new-tab action deliberately opens a duplicate behind the user.
      await f.w.openInNewTab(
        first.id,
        page.url,
        vpn: false,
        local: false,
        show: false,
      );
      await tester.pumpAndSettle();
      expect(f.w.active, first);
      expect(f.w.tabs.length, count + 1);
      await openToolbarSearch(tester);
      expect(find.text('Open pages'), findsOneWidget);
      final close = find.descendant(
        of: find.byType(ToolbarSearchList),
        matching: find.byTooltip('Close Browser'),
      );
      await tester.tap(close.last);
      await tester.pumpAndSettle();
      expect(f.w.tabs.length, count);
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      await openToolbarSearch(tester);
      await tester.tap(find.byTooltip('Open beside current page').last);
      await tester.pumpAndSettle();
      expect(f.w.shownSplit!.layout.tabs, contains(first));
      expect(f.w.shownSplit!.layout.tabs, hasLength(2));
      expect(find.byType(ToolbarSearchList), findsNothing);
      await toggle();
      expect(find.byType(WorkspaceTabs), findsOneWidget);
      expect(AddressSwitching(prefs).on, isFalse);
      expect(first.page, same(page));
      await tester.pumpWidget(const SizedBox());
    },
  );

  test('a typed address finds an unloaded page only on its network', () async {
    SharedPreferences.setMockInitialValues({});
    final mode = AddressSwitching(await SharedPreferences.getInstance());
    addTearDown(mode.dispose);
    final f = Fixture();
    addTearDown(f.w.dispose);
    await f.w.start();
    final vpn = await f.w.openApp(f.w.apps.first, route: BrowserRoute.vpn);
    final device = await f.w.openApp(f.w.apps.first);
    final uri = Uri.parse(vpn.address!);
    expect(f.w.unload(vpn), isTrue);
    expect(mode.matching(f.w, uri), device);
    final other = await f.w.openApp(f.w.apps.first, route: BrowserRoute.vpn);
    (other.page as FakePage).url = 'https://elsewhere.example/';
    expect(mode.matching(f.w, uri), vpn);
    expect(vpn.page, isNull);
  });

  testWidgets(
    'tab limits unload idle pages and keep edited pages during the trial',
    (tester) async {
      SharedPreferences.setMockInitialValues({'maxLoadedTabs': 1});
      final prefs = await SharedPreferences.getInstance();
      final mode = AddressSwitching(prefs)..turn(true);
      final f = Fixture();
      addTearDown(f.w.dispose);
      final memory = TabUnloading(f.w, prefs, addressSwitching: mode);
      addTearDown(memory.dispose);
      addTearDown(mode.dispose);
      await f.w.loadConfig();
      final draft = await f.w.openApp(f.w.apps.first);
      (draft.page as FakePage).edited = true;
      final idle = await f.w.openApp(f.w.apps.first);
      await f.w.openApp(f.w.apps.last);
      await tester.pump();
      expect(draft.page, isNotNull);
      expect(idle.unloaded, isNotNull);
    },
  );
}
