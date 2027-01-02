import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/address_switching.dart';
import 'package:relay_flutter/pages/browser_route.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/phone_bar_hiding.dart';
import 'package:relay_flutter/tab_search.dart';
import 'package:relay_flutter/toolbar_search_input.dart';
import 'package:relay_flutter/toolbar_search_list.dart';
import 'package:relay_flutter/workspace.dart';
import 'package:relay_flutter/workspace_tabs.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/fake_page.dart';
import 'support/fixture.dart';
import 'support/phone.dart';
import 'support/toolbar_search.dart';

void main() {
  testWidgets('the phone address field puts recently shown tabs nearest it '
      'before typing and after clearing', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final mode = AddressSwitching(await SharedPreferences.getInstance())
      ..turn(true);
    final f = Fixture();
    await f.w.start();
    phone(tester);
    await tester.pumpWidget(
      RelayApp(
        workspace: f.w,
        initialChatOpen: false,
        saveDraft: (_) async {},
        phoneBar: PhoneBarHiding(),
        addressSwitching: mode,
        tabSearch: TabSearch(f.w.api),
      ),
    );
    final browser = await f.w.openApp(f.w.apps[0]);
    final room = await f.w.openApp(f.w.apps[1]);
    final research = await f.w.openApp(f.w.apps[2]);
    f.w.select(browser);
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip(toolbarSearchHint));
    await tester.pumpAndSettle();

    final list = find.byType(ToolbarSearchList);
    Finder row(String title) =>
        find.descendant(of: list, matching: find.text(title));
    double y(String title) => tester.getCenter(row(title)).dy;
    expect(y(browser.title), greaterThan(y(research.title)));
    expect(y(research.title), greaterThan(y(room.title)));

    await tester.enterText(toolbarField, room.title);
    await tester.pumpAndSettle();
    expect(row(research.title), findsNothing);
    await tester.enterText(toolbarField, '');
    await tester.pumpAndSettle();
    expect(y(research.title), greaterThan(y(room.title)));
    await tester.tap(row(research.title));
    await tester.pumpAndSettle();
    expect(f.w.active, research);
    await tester.pumpWidget(const SizedBox());
  });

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

  test('an address finds an unloaded page only on its network, and none while '
      'the mode is off', () async {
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
    expect(mode.tabShowing(f.w, uri, BrowserRoute.device), isNull);
    mode.turn(true);
    expect(mode.tabShowing(f.w, uri, BrowserRoute.device), device);
    final other = await f.w.openApp(f.w.apps.first, route: BrowserRoute.vpn);
    (other.page as FakePage).url = 'https://elsewhere.example/';
    expect(mode.tabShowing(f.w, uri, BrowserRoute.vpn), vpn);
    expect(vpn.page, isNull);
  });

  test('a local link finds the tab that shows it: on Windows by its own '
      'address, elsewhere by relay.localhost', () async {
    SharedPreferences.setMockInitialValues({});
    final mode = AddressSwitching(await SharedPreferences.getInstance())
      ..turn(true);
    addTearDown(mode.dispose);
    final f = Fixture();
    addTearDown(f.w.dispose);
    await f.w.start();
    final tab = await f.w.openApp(f.w.apps.first, route: BrowserRoute.local);
    final page = tab.page as FakePage;
    addTearDown(() => debugDefaultTargetPlatformOverride = null);
    WorkspaceTab? showing(String host) => mode.tabShowing(
      f.w,
      Uri.parse('http://$host:9766'),
      BrowserRoute.local,
    );

    debugDefaultTargetPlatformOverride = TargetPlatform.windows;
    page.url = 'http://127.0.0.1:9766/';
    expect(showing('127.0.0.1'), tab);
    expect(showing('localhost'), isNull);

    page.url = 'http://relay.localhost:9766/';
    for (final platform in [TargetPlatform.macOS, TargetPlatform.android]) {
      debugDefaultTargetPlatformOverride = platform;
      expect(showing('127.0.0.1'), tab);
      expect(showing('localhost'), tab);
    }
  });

  test('in the mode a link that opens a new tab goes to the open tab that '
      'shows its address on its network, shown or behind', () async {
    SharedPreferences.setMockInitialValues({});
    final told = <bool>[];
    final mode = AddressSwitching(
      await SharedPreferences.getInstance(),
      (on) async => told.add(on),
    )..turn(true);
    addTearDown(mode.dispose);
    // The native pages hear the setting at once and at each change.
    expect(told, [false, true]);
    late final Fixture f;
    f = Fixture(
      openTabShowing: (url, route) => mode.tabShowing(f.w, url, route),
    );
    addTearDown(f.w.dispose);
    await f.w.start();
    final open = await f.w.openApp(f.w.apps.first);
    (open.page! as FakePage).url = 'https://a.example/';
    final opener = await f.w.openApp(f.w.apps.first);
    Future<void> link(String url, {bool show = true, bool vpn = false}) =>
        f.w.openInNewTab(opener.id, url, vpn: vpn, local: false, show: show);

    await link('https://a.example/', show: false);
    expect(f.w.tabs, [open, opener]);
    expect(f.w.active, opener);
    await link('https://a.example');
    expect(f.w.tabs, [open, opener]);
    expect(f.w.active, open);
    // Another network, or another address, opens a tab.
    await link('https://a.example/', vpn: true);
    await link('https://a.example/b');
    expect(f.w.tabs, hasLength(4));
    mode.turn(false);
    await link('https://a.example/');
    expect(f.w.tabs, hasLength(5));
  });
}
