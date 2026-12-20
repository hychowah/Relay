import 'dart:async';
import 'dart:ui' as ui;

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/android_full_screen.dart';
import 'package:relay_flutter/desktop_bar.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/phone_bar.dart';
import 'package:relay_flutter/phone_bar_hiding.dart';
import 'package:relay_flutter/tab_pill.dart';
import 'package:relay_flutter/tab_search.dart';
import 'package:relay_flutter/toolbar_search_input.dart';
import 'package:relay_flutter/toolbar_search_list.dart';
import 'package:relay_flutter/workspace.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/fake_page.dart';
import 'support/fixture.dart';
import 'support/toolbar_search.dart';

void main() {
  void phone(WidgetTester tester) {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
  }

  /// A phone showing [Fixture]'s workspace, with the tab search when
  /// [search].
  Future<Fixture> shown(WidgetTester tester, {bool search = false}) async {
    final f = Fixture();
    await f.w.start();
    phone(tester);
    await tester.pumpWidget(
      RelayApp(
        workspace: f.w,
        initialChatOpen: false,
        saveDraft: (_) async {},
        tabSearch: search
            ? TabSearch(f.w.api, pause: const Duration(days: 1))
            : null,
        phoneBar: PhoneBarHiding(),
      ),
    );
    await tester.pumpAndSettle();
    return f;
  }

  testWidgets('the phone bar is the one bar under the page, shows the tab, '
      'and the progress line stays above it', (tester) async {
    final f = await shown(tester);
    final browser = await f.w.openApp(f.w.apps[0]);
    await tester.pumpAndSettle();
    final page = tester.getRect(find.byKey(ValueKey('page-${browser.id}')));
    final bar = tester.getRect(find.byType(PhoneBar));
    expect(find.byType(DesktopBar), findsNothing);
    expect(page.top, 0);
    expect(bar.top, greaterThanOrEqualTo(page.bottom));
    expect(bar.bottom, lessThanOrEqualTo(844));
    final pill = find.byTooltip(toolbarSearchHint);
    expect(
      find.descendant(of: pill, matching: find.text(browser.title)),
      findsOneWidget,
    );
    expect(
      find.descendant(of: pill, matching: find.text('example.com')),
      findsOneWidget,
    );

    f.w.conversationId = 'conversation';
    f.runs = [
      {'id': 'run', 'status': 'running'},
    ];
    await f.w.refresh();
    await tester.pumpAndSettle();
    expect(
      tester.getRect(find.text('Stop')).bottom,
      lessThanOrEqualTo(page.bottom),
    );
    f.runs = [];
    await f.w.refresh();
    await tester.pumpAndSettle();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('the pill opens the search, whose list reads up from the field '
      'and stays above the keyboard', (tester) async {
    final f = await shown(tester, search: true);
    await f.w.openApp(f.w.apps[0]);
    final room = await f.w.openApp(f.w.apps[1]);
    await f.w.openApp(f.w.apps[2]);
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip(toolbarSearchHint));
    await tester.pumpAndSettle();
    tester.testTextInput.enterText('Room');
    await tester.pumpAndSettle();
    final list = find.byType(ToolbarSearchList);
    // Enter's row is last, nearest the field; the tab's own row also
    // switches.
    final best = tester.getRect(find.text('Switch to tab').last);
    final tabs = tester.getRect(
      find.descendant(of: list, matching: find.text('Tabs')),
    );
    // The row Enter opens sits next to the field, the Tabs column above it.
    expect(best.top, greaterThan(tabs.bottom));
    expect(
      find.descendant(of: list, matching: find.text(room.title)),
      findsNWidgets(2),
    );
    final field = find.byType(ToolbarSearchInput);
    expect(tester.getRect(list).bottom, lessThan(tester.getRect(field).top));
    // The on-screen keyboard lifts the bar, and the list stays above it.
    const keyboard = 300.0;
    tester.view.viewInsets = const FakeViewPadding(bottom: keyboard);
    addTearDown(tester.view.resetViewInsets);
    await tester.pumpAndSettle();
    expect(tester.getRect(list).bottom, lessThan(tester.getRect(field).top));
    expect(
      tester.getRect(find.byType(PhoneBar)).bottom,
      lessThanOrEqualTo(844 - keyboard),
    );
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('the keyboard slides over the page, which keeps its size; the '
      "bar and chat rise above it only for Relay's own fields", (tester) async {
    final f = Fixture();
    await f.w.start();
    final browser = await f.w.openApp(f.w.apps[0]);
    phone(tester);
    // A gesture bar at the foot, which the keyboard covers.
    tester.view.padding = const FakeViewPadding(bottom: 20);
    tester.view.viewPadding = const FakeViewPadding(bottom: 20);
    addTearDown(tester.view.resetPadding);
    addTearDown(tester.view.resetViewPadding);
    await tester.pumpWidget(
      RelayApp(
        workspace: f.w,
        initialChatOpen: false,
        saveDraft: (_) async {},
        phoneBar: PhoneBarHiding(),
      ),
    );
    await tester.pumpAndSettle();
    final page = find.byKey(ValueKey('page-${browser.id}'));
    final bar = find.byType(PhoneBar);
    final shown = tester.getRect(page);
    final resting = tester.getRect(bar);
    const keyboard = 300.0;
    Future<void> showKeyboard(bool shown) async {
      tester.view.padding = FakeViewPadding(bottom: shown ? 0 : 20);
      tester.view.viewInsets = FakeViewPadding(bottom: shown ? keyboard : 0);
      await tester.pumpAndSettle();
    }

    addTearDown(tester.view.resetViewInsets);

    // A field in the page has the keyboard: nothing of Relay's covers the
    // page above it.
    await showKeyboard(true);
    expect(tester.getRect(page), shown);
    expect(tester.getRect(bar), resting);
    await showKeyboard(false);

    // The bar's search rises with the keyboard and still takes taps.
    await tester.tap(find.byTooltip(toolbarSearchHint));
    await tester.pumpAndSettle();
    await showKeyboard(true);
    expect(tester.getRect(page), shown);
    expect(tester.getRect(bar).bottom, 844 - keyboard);
    await tester.tap(find.text('New tab'));
    await tester.pumpAndSettle();
    expect(tester.widget<FilterChip>(find.byType(FilterChip)).selected, true);
    await showKeyboard(false);

    // Chat's own field lifts the sheet above the bar on the keyboard.
    FocusManager.instance.primaryFocus?.unfocus();
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Toggle chat'));
    await tester.pumpAndSettle();
    final panel = find.byKey(const ValueKey('conversation-panel'));
    await tester.tap(
      find.descendant(of: panel, matching: find.byType(TextField)),
    );
    await showKeyboard(true);
    expect(tester.getRect(page), shown);
    expect(tester.getRect(bar).bottom, 844 - keyboard);
    expect(tester.getRect(panel).bottom, tester.getRect(bar).top);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets("a tap on a VPN tab's tag opens the search like the rest of the "
      'pill', (tester) async {
    final f = await shown(tester);
    final browser = await f.w.openApp(f.w.apps[0]);
    await f.w.toggleVpn();
    await tester.pumpAndSettle();
    await tester.tap(find.byType(VpnTag));
    await tester.pumpAndSettle();
    expect(
      tester.widget<TextField>(toolbarField).controller!.text,
      browser.address,
    );
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets("the search's Copy button copies the field's text and keeps "
      'the search open; an empty field has none', (tester) async {
    final f = await shown(tester);
    final browser = await f.w.openApp(f.w.apps[0]);
    await tester.pumpAndSettle();
    String? copied;
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async {
        if (call.method == 'Clipboard.setData') {
          copied = (call.arguments as Map)['text'] as String?;
        }
        return null;
      },
    );
    addTearDown(
      () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        null,
      ),
    );
    await tester.tap(find.byTooltip(toolbarSearchHint));
    await tester.pumpAndSettle();
    final withText = tester.getRect(toolbarField);
    await tester.tap(find.byTooltip('Copy'));
    await tester.pumpAndSettle();
    expect(copied, browser.address);
    expect(find.byTooltip('Copied'), findsOneWidget);
    expect(tester.widget<TextField>(toolbarField).focusNode!.hasFocus, isTrue);

    tester.testTextInput.enterText('news');
    await tester.pumpAndSettle();
    expect(find.byTooltip('Copied'), findsNothing);
    await tester.tap(find.byTooltip('Copy'));
    await tester.pumpAndSettle();
    expect(copied, 'news');

    tester.testTextInput.enterText('');
    await tester.pumpAndSettle();
    expect(find.byTooltip('Copy'), findsNothing);
    expect(find.byTooltip('Copied'), findsNothing);
    expect(tester.getRect(toolbarField), withText);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('holding the pill fills it and reloads the Browser page, whose '
      'line and pill follow the load; sliding off cancels', (tester) async {
    final f = await shown(tester);
    final browser = await f.w.openApp(f.w.apps[0]);
    await tester.pumpAndSettle();
    final page = browser.page as FakePage;
    final pill = find.byTooltip(toolbarSearchHint);
    final line = find.descendant(
      of: find.byType(PhoneBar),
      matching: find.byType(LinearProgressIndicator),
    );

    // The fill shows only after a moment, and sliding off ends it.
    final press = await tester.startGesture(tester.getCenter(pill));
    await tester.pump(const Duration(milliseconds: 100));
    expect(find.text('Hold to reload'), findsNothing);
    await tester.pump(const Duration(milliseconds: 200));
    expect(find.text('Hold to reload'), findsOneWidget);
    await press.moveBy(const Offset(0, -40));
    await tester.pump();
    await press.up();
    await tester.pumpAndSettle();
    expect(find.text('Hold to reload'), findsNothing);
    expect(page.actions, isEmpty);
    expect(find.byType(ToolbarSearchInput), findsNothing);

    await tester.longPress(pill);
    await tester.pump();
    expect(page.actions, ['reload']);
    expect(find.text('Reloading · example.com'), findsOneWidget);
    expect(tester.widget<LinearProgressIndicator>(line).value, isNull);
    page.loadProgress.value = 0;
    await tester.pump();
    page.loadProgress.value = .4;
    await tester.pump();
    expect(tester.widget<LinearProgressIndicator>(line).value, .4);
    page.loadProgress.value = null;
    await tester.pumpAndSettle();
    expect(find.text('example.com'), findsOneWidget);
    expect(line, findsNothing);

    // A reload whose load never starts stops showing after a while.
    await tester.longPress(pill);
    await tester.pump();
    expect(find.text('Reloading · example.com'), findsOneWidget);
    await tester.pump(const Duration(seconds: 10));
    await tester.pumpAndSettle();
    expect(find.text('example.com'), findsOneWidget);

    // A reload that fails, such as offline, says so until the next load;
    // the finish that follows a failure changes nothing.
    await tester.longPress(pill);
    await tester.pump();
    page.startLoad();
    page.endLoad(failed: true);
    page.endLoad();
    await tester.pumpAndSettle();
    expect(find.text("Didn't reload"), findsOneWidget);
    expect(line, findsNothing);
    page.startLoad();
    await tester.pump();
    expect(find.text("Didn't reload"), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets("holding an app tab's pill covers its page with a faded picture "
      'of it until its view is back', (tester) async {
    final f = await shown(tester);
    final room = await f.w.openApp(f.w.apps[1]);
    await tester.pumpAndSettle();
    final old = room.page as FakePage;
    old.frame = await tester.runAsync(() async {
      final recorder = ui.PictureRecorder();
      Canvas(recorder).drawColor(Colors.blue, BlendMode.src);
      final image = await recorder.endRecording().toImage(40, 80);
      final png = await image.toByteData(format: ui.ImageByteFormat.png);
      image.dispose();
      return png!.buffer.asUint8List();
    });
    final view = f.holdView = Completer();
    await tester.longPress(find.byTooltip(toolbarSearchHint));
    await tester.pump();
    final cover = find.byKey(ValueKey('reload-${room.id}'));
    expect(
      find.descendant(of: cover, matching: find.byType(Image)),
      findsOneWidget,
    );
    expect(find.byKey(ValueKey('loading-${room.id}')), findsNothing);
    expect(find.text('Reloading…'), findsOneWidget);
    expect(old.disposed, isTrue);

    view.complete();
    await tester.pumpAndSettle();
    expect(cover, findsNothing);
    expect(find.text('Reloading…'), findsNothing);
    expect((room.page as FakePage).lastCommand!['intent']['state'], {
      'zone': 'work',
    });
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets("a failed reload says so on the pill, and the page's Try again "
      'loads it', (tester) async {
    final f = await shown(tester);
    final reading = await f.w.openApp(f.w.apps[0]);
    await f.w.openApp(f.w.apps[1]);
    f.w.unload(reading);
    FakePage.navigateError = StateError('No network');
    addTearDown(() => FakePage.navigateError = null);
    f.w.select(reading);
    await tester.pumpAndSettle();
    expect(find.text("Didn't reload"), findsOneWidget);
    expect(find.textContaining('No network'), findsOneWidget);
    expect(find.textContaining(reloadRetryHint), findsNothing);

    FakePage.navigateError = null;
    await tester.tap(find.text('Try again'));
    await tester.pumpAndSettle();
    expect((reading.page as FakePage).navigated, [
      'restore https://example.com/desk',
    ]);
    expect(find.text("Didn't reload"), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('closing a matching tab keeps the filled address ready to open', (
    tester,
  ) async {
    final f = await shown(tester, search: true);
    final browser = await f.w.openApp(f.w.apps[0]);
    final here = await f.w.openApp(f.w.apps[1]);
    final address = browser.address!;
    f.historyPages = [
      {'url': address, 'title': 'Earlier visit'},
    ];
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip(toolbarSearchHint));
    await tester.pumpAndSettle();
    tester.testTextInput.enterText('e');
    await tester.pumpAndSettle();
    expect(find.text('Earlier visit'), findsNothing);
    await tester.tap(find.byTooltip('Close ${browser.title}'));
    await tester.pumpAndSettle();
    expect(f.w.active, here);
    expect(f.w.tabs, isNot(contains(browser)));
    expect(find.text('Earlier visit'), findsOneWidget);
    expect(find.text('Go to address'), findsOneWidget);
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.pumpAndSettle();
    expect(f.w.active!.address, address);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('the New tab toggle keeps the search open, and the pick opens '
      "a tab's page in a new tab", (tester) async {
    final f = await shown(tester, search: true);
    final browser = await f.w.openApp(f.w.apps[0]);
    await f.w.openApp(f.w.apps[1]);
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip(toolbarSearchHint));
    await tester.pumpAndSettle();
    tester.testTextInput.enterText(browser.title);
    await tester.pumpAndSettle();
    expect(find.text('Switch to tab'), findsWidgets);
    await tester.tap(find.text('New tab'));
    await tester.pumpAndSettle();
    expect(find.byType(ToolbarSearchInput), findsOneWidget);
    // Picked now, the tab's page opens anew, so no row says it switches.
    expect(find.text('Switch to tab'), findsNothing);

    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.pumpAndSettle();
    expect(f.w.tabs, hasLength(3));
    expect(f.w.active, isNot(browser));
    expect(f.w.active!.isBrowser, isTrue);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('the tab list puts the shown tab at the bottom and the one '
      'before it above, closes and shows tabs, and searches or opens one', (
    tester,
  ) async {
    final f = await shown(tester);
    final browser = await f.w.openApp(f.w.apps[0]);
    final room = await f.w.openApp(f.w.apps[1]);
    final research = await f.w.openApp(f.w.apps[2]);
    await tester.pumpAndSettle();
    final sheet = find.byType(BottomSheet);
    Future<void> openList() async {
      await tester.tap(find.byTooltip('Tabs'));
      await tester.pumpAndSettle();
    }

    double y(WorkspaceTab tab) => tester
        .getCenter(find.descendant(of: sheet, matching: find.text(tab.title)))
        .dy;

    await openList();
    expect(y(research), greaterThan(y(room)));
    expect(y(room), greaterThan(y(browser)));
    expect(find.descendant(of: sheet, matching: find.text('Shown')), findsOne);

    await tester.tap(find.byTooltip('Close ${browser.title}'));
    await tester.pumpAndSettle();
    expect(f.w.tabs, [room, research]);
    await tester.tap(
      find.descendant(of: sheet, matching: find.text(room.title)),
    );
    await tester.pumpAndSettle();
    expect(sheet, findsNothing);
    expect(f.w.active, room);

    await openList();
    await tester.tap(find.text('Search tabs and pages'));
    await tester.pumpAndSettle();
    expect(find.byType(ToolbarSearchInput), findsOneWidget);
    await tester.tapAt(const Offset(195, 200));
    await tester.pumpAndSettle();

    await openList();
    await tester.tap(
      find.descendant(of: sheet, matching: find.byTooltip('New tab')),
    );
    await tester.pumpAndSettle();
    expect(f.w.tabs, hasLength(3));
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('the previous-tab button shows the tab shown before, flips '
      'back on a second tap, and is gone with one tab', (tester) async {
    final f = await shown(tester);
    final browser = await f.w.openApp(f.w.apps[0]);
    await tester.pumpAndSettle();
    expect(find.byTooltip('Back to ${browser.title}'), findsNothing);

    final room = await f.w.openApp(f.w.apps[1]);
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Back to ${browser.title}'));
    await tester.pumpAndSettle();
    expect(f.w.active, browser);
    await tester.tap(find.byTooltip('Back to ${room.title}'));
    await tester.pumpAndSettle();
    expect(f.w.active, room);

    f.w.closeTab(browser);
    await tester.pumpAndSettle();
    expect(find.byTooltip('Back to ${browser.title}'), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a tab closed from the tab list goes at once, and its row '
      'slides away before the row above takes its place', (tester) async {
    final f = await shown(tester);
    final browser = await f.w.openApp(f.w.apps[0]);
    final room = await f.w.openApp(f.w.apps[1]);
    final research = await f.w.openApp(f.w.apps[2]);
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Tabs'));
    await tester.pumpAndSettle();
    final sheet = find.byType(BottomSheet);
    Finder row(WorkspaceTab tab) =>
        find.descendant(of: sheet, matching: find.text(tab.title));
    Rect tile(WorkspaceTab tab) => tester.getRect(
      find.ancestor(of: row(tab), matching: find.byType(ListTile)),
    );
    final roomPlace = tile(room);

    await tester.tap(find.byTooltip('Close ${room.title}'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 120));
    expect(f.w.tabs, [browser, research]);
    expect(tile(room).left, greaterThan(roomPlace.left));

    await tester.pumpAndSettle();
    expect(row(room), findsNothing);
    expect(tile(browser).bottom, roomPlace.bottom);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('where the phone asks for less motion, a closed row goes at '
      'once', (tester) async {
    tester.platformDispatcher.accessibilityFeaturesTestValue =
        const FakeAccessibilityFeatures(disableAnimations: true);
    addTearDown(tester.platformDispatcher.clearAccessibilityFeaturesTestValue);
    final f = await shown(tester);
    final browser = await f.w.openApp(f.w.apps[0]);
    await f.w.openApp(f.w.apps[1]);
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Tabs'));
    await tester.pumpAndSettle();

    await tester.tap(find.byTooltip('Close ${browser.title}'));
    await tester.pump();
    await tester.pump();
    expect(find.byTooltip('Close ${browser.title}'), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('the tab list closes the shown tab, even the only one, and '
      'stays open', (tester) async {
    final f = await shown(tester);
    final browser = await f.w.openApp(f.w.apps[0]);
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Tabs'));
    await tester.pumpAndSettle();
    final sheet = find.byType(BottomSheet);
    expect(find.descendant(of: sheet, matching: find.text('Shown')), findsOne);

    await tester.tap(find.byTooltip('Close ${browser.title}'));
    await tester.pumpAndSettle();
    expect(f.w.tabs, isEmpty);
    expect(sheet, findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets("Tools acts on the shown Browser tab, turns off what an app's "
      'tab lacks, reloads an app tab, and Record marks Tools', (tester) async {
    final f = await shown(tester);
    final browser = await f.w.openApp(f.w.apps[0]);
    final page = browser.page! as FakePage;
    await tester.pumpAndSettle();
    ButtonStyleButton tool(String label) => tester.widget(
      find.ancestor(
        of: find.text(label),
        matching: find.byWidgetPredicate((w) => w is ButtonStyleButton),
      ),
    );

    await tester.tap(find.byTooltip('Tools'));
    await tester.pumpAndSettle();
    expect(tool('Back').onPressed, isNull);
    // The open sheet follows the page, which can now go back.
    page.canGoBack = true;
    page.changed(false);
    await tester.pumpAndSettle();
    expect(tool('Back').onPressed, isNotNull);
    expect(tool('Forward').onPressed, isNull);
    await tester.tap(find.text('Back'));
    await tester.pumpAndSettle();
    expect(find.byType(BottomSheet), findsNothing);
    expect(page.actions, ['back']);

    final room = await f.w.openApp(f.w.apps[1]);
    final roomPage = room.page! as FakePage;
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Tools'));
    await tester.pumpAndSettle();
    expect(tool('Back').onPressed, isNull);
    // An app tab gets a new page that reopens its view.
    await tester.tap(find.text('Reload'));
    await tester.pumpAndSettle();
    expect(roomPage.disposed, isTrue);
    expect((room.page! as FakePage).lastCommand!['intent']['state'], {
      'zone': 'work',
    });

    await tester.tap(find.byTooltip('Tools'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Record'));
    await tester.pumpAndSettle();
    expect(f.w.recorder.recording, isTrue);
    expect(
      tester
          .widget<Badge>(
            find.descendant(
              of: find.byTooltip('Tools'),
              matching: find.byType(Badge),
            ),
          )
          .isLabelVisible,
      isTrue,
    );
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('Tools keeps every pick in the lower half of the screen, and '
      'Appearance opens its settings there too', (tester) async {
    final f = await shown(tester);
    await tester.tap(find.byTooltip('Tools'));
    await tester.pumpAndSettle();
    Finder inSheet(String label) => find.descendant(
      of: find.byType(BottomSheet),
      matching: find.text(label),
    );
    void inReach(List<String> labels) {
      for (final label in labels) {
        expect(
          tester.getRect(inSheet(label)).top,
          greaterThan(844 / 2),
          reason: label,
        );
      }
    }

    inReach([
      'App library',
      'Bots',
      'Memory',
      'App servers',
      'Shared folders',
      'Provider and model',
      'Reconnect',
      'Chat only',
      'Appearance',
      'Tabs',
      'Stored data',
      'Reports',
      'Record',
      'Reload',
    ]);
    // The first entry sits in the bottom row, nearest the thumb.
    expect(
      tester.getRect(inSheet('App library')).top,
      greaterThan(tester.getRect(inSheet('Reports')).top),
    );

    await tester.tap(inSheet('Appearance'));
    await tester.pumpAndSettle();
    expect(inSheet('App library'), findsNothing);
    inReach(['Appearance', 'System', 'Light', 'Dark']);
    await tester.tap(inSheet('Appearance'));
    await tester.pumpAndSettle();
    expect(inSheet('App library'), findsOneWidget);

    // A setting picked in a submenu closes the sheet and takes effect.
    expect(f.w.newestTabFirst, isFalse);
    await tester.tap(inSheet('Tabs'));
    await tester.pumpAndSettle();
    await tester.tap(inSheet('Newest tab first'));
    await tester.pumpAndSettle();
    expect(find.byType(BottomSheet), findsNothing);
    expect(f.w.newestTabFirst, isTrue);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('the back gesture closes chat, then goes back in the page, then '
      'leaves the app', (tester) async {
    final left = <String>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async {
        if (call.method == 'SystemNavigator.pop') left.add(call.method);
        return null;
      },
    );
    addTearDown(
      () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        null,
      ),
    );
    final f = Fixture();
    await f.w.start();
    final browser = await f.w.openApp(f.w.apps[0]);
    final page = browser.page! as FakePage;
    page.canGoBack = true;
    phone(tester);
    await tester.pumpWidget(
      RelayApp(
        workspace: f.w,
        saveDraft: (_) async {},
        phoneBar: PhoneBarHiding(),
      ),
    );
    await tester.pumpAndSettle();
    final panel = find.byKey(const ValueKey('conversation-panel'));
    expect(panel, findsOneWidget);

    Future<void> back() async {
      await tester.binding.handlePopRoute();
      await tester.pumpAndSettle();
    }

    await back();
    expect(panel, findsNothing);
    expect(page.actions, isEmpty);
    await back();
    expect(page.actions, ['back']);
    expect(left, isEmpty);
    page.canGoBack = false;
    page.changed(false);
    await tester.pumpAndSettle();
    await back();
    expect(page.actions, ['back']);
    expect(left, ['SystemNavigator.pop']);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('in Full screen the page uses the top of the screen', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({'fullScreen': true});
    final prefs = await SharedPreferences.getInstance();
    const window = MethodChannel('app.relay/browser');
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      window,
      (_) async => null,
    );
    addTearDown(
      () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        window,
        null,
      ),
    );
    final f = Fixture();
    await f.w.start();
    final browser = await f.w.openApp(f.w.apps[0]);
    phone(tester);
    // The camera's cutout stays as padding once the status bar hides.
    tester.view.padding = const FakeViewPadding(top: 100);
    addTearDown(tester.view.resetPadding);
    final fullScreen = FullScreen(prefs);
    await tester.pumpWidget(
      RelayApp(
        workspace: f.w,
        initialChatOpen: false,
        saveDraft: (_) async {},
        fullScreen: fullScreen,
        phoneBar: PhoneBarHiding(),
      ),
    );
    await tester.pumpAndSettle();
    final page = find.byKey(ValueKey('page-${browser.id}'));
    expect(tester.getRect(page).top, 0);
    fullScreen.turn(false);
    await tester.pumpAndSettle();
    expect(tester.getRect(page).top, 100);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('Full screen under Tools hides the status bar and is saved', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    // What the window was asked to do with the status bar (StatusBar.kt).
    final hidden = <Object?>[];
    const window = MethodChannel('app.relay/browser');
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(window, (
      call,
    ) async {
      if (call.method == 'hideStatusBar') hidden.add(call.arguments['hidden']);
      return null;
    });
    addTearDown(
      () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        window,
        null,
      ),
    );
    final f = Fixture();
    await f.w.start();
    phone(tester);
    await tester.pumpWidget(
      RelayApp(
        workspace: f.w,
        saveDraft: (_) async {},
        fullScreen: FullScreen(prefs),
        phoneBar: PhoneBarHiding(),
      ),
    );
    await tester.pumpAndSettle();
    expect(hidden, [false]);

    Future<void> turn() async {
      await tester.tap(find.byTooltip('Tools'));
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.text('Appearance'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Appearance'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Full screen'));
      await tester.pumpAndSettle();
    }

    await turn();
    expect(prefs.getBool('fullScreen'), isTrue);
    expect(hidden.last, true);
    // It opens hidden on the next start.
    FullScreen(prefs);
    expect(hidden, [false, true, true]);

    await turn();
    expect(prefs.getBool('fullScreen'), isFalse);
    expect(hidden.last, false);
    await tester.pumpWidget(const SizedBox());
  });
}
