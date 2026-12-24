import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/split_layout.dart';
import 'package:relay_flutter/workspace.dart';

import 'support/fake_page.dart';
import 'support/fixture.dart';

/// Saving the open tabs, restoring them at start (only the shown tab loads),
/// Reconnect's retry and opening another device's tabs.
void main() {
  // The bug recorder listens to the keyboard.
  TestWidgetsFlutterBinding.ensureInitialized();

  test('copying tabs from a split\'s empty pane keeps the split', () async {
    final f = Fixture();
    addTearDown(f.w.dispose);
    await f.w.start();
    final room = await f.w.openApp(f.w.apps[1]);
    f.w.newTab();
    final blank = f.w.active!;
    f.w.dropInSplit(room, blank, SplitSide.right);
    final split = f.w.shownSplit!;
    f.w.select(blank);
    await f.w.openDeviceTabs({
      'active': 0,
      'tabs': [
        {'id': 'other', 'appId': 'browser', 'url': 'https://news.example/'},
      ],
    });
    expect(f.w.tabs, contains(blank));
    expect(split.layout.tabs, [blank, room]);
    expect(
      f.w.tabs.map((tab) => tab.id),
      isNot(contains('other')),
      reason: 'a copy gets ids of its own',
    );
  });

  test(
    'saved tabs survive an offline start and a tab that fails to load stays',
    () async {
      List<Object?> storedApps(Fixture f) => [
        for (final tab in f.stored.last['tabs'] as List) tab['appId'],
      ];
      final saved = <String, dynamic>{
        'active': 1,
        'tabs': [
          {
            'appId': 'browser',
            'url': 'about:blank',
            'context': {
              'viewId': 'browser',
              'state': {'url': 'about:blank'},
            },
          },
          {
            'appId': 'room-layout',
            'context': {
              'viewId': 'room',
              'state': {'zone': 'work'},
            },
          },
        ],
      };
      final f = Fixture(session: saved);
      addTearDown(f.w.dispose);
      f.offline = true;
      await f.w.start();
      f.w.newTab();
      f.w.closeTab(f.w.active!);
      expect(f.stored, isEmpty);
      expect(f.w.pendingSession, saved);
      f.offline = false;
      f.appDown = true;
      await f.w.start();
      expect(f.w.pendingSession, isNull);
      final [browser, room] = f.w.tabs;
      expect(f.w.active, same(room));
      expect(room.page, isNull);
      expect(room.error, startsWith('Could not load Room layout again'));
      expect(room.error, contains('App is down.'));
      expect(browser.page, isNull, reason: 'a tab not shown does not load');
      expect(storedApps(f), ['browser', 'room-layout']);
      expect(
        f.stored.last['tabs'][1]['context'],
        saved['tabs'][1]['context'],
        reason: 'the view waits to load again',
      );
      f.appDown = false;
      f.w.select(room);
      await room.reloading;
      expect(room.error, isNull);
      expect((room.page as FakePage).lastCommand!['intent']['state'], {
        'zone': 'work',
      });
      f.w.select(browser);
      await browser.reloading;
      expect(
        (browser.page as FakePage).lastCommand,
        isNull,
        reason: 'an unused Browser tab reopens on its start page',
      );
      expect((browser.page as FakePage).spec.startPage, isTrue);
      await f.w.start();
      expect(f.w.tabs.length, 2);
    },
  );
  test(
    'an app tab keeps its page when the app cannot show the saved view',
    () async {
      // As when the app's own data cannot be reached yet after waking.
      final f = Fixture(
        session: {
          'active': 0,
          'tabs': [
            {
              'appId': 'room-layout',
              'context': {
                'viewId': 'room',
                'state': {'zone': 'work'},
              },
            },
          ],
        },
      )..failRoomRestore = true;
      addTearDown(f.w.dispose);
      f.w.recorder.start();
      addTearDown(f.w.recorder.stop);
      await f.w.start();
      final room = f.w.active!;
      expect(room.error, isNull);
      expect(
        room.loadedPage,
        isNotNull,
        reason: 'the app shows its own screen, as a new tab of it would',
      );
      expect((room.page as FakePage).disposed, isFalse);
      expect(
        f.w.recorder.events
            .where((e) => e['type'] == 'error')
            .single['message'],
        'Could not show the saved view: Unavailable',
        reason: 'a bug report still says why the view did not open',
      );
    },
  );
  test('a Browser tab saved without its page title shows its site', () async {
    final f = Fixture(
      session: {
        'active': 0,
        'tabs': [
          {'appId': 'room-layout'},
          // Saved by a build that kept no titles, then by one that kept the
          // app's name in their place.
          {'appId': 'browser', 'url': 'https://twitch.tv/videos/1'},
          {
            'appId': 'browser',
            'url': 'https://www.github.com/x',
            'title': 'Browser',
          },
          {'appId': 'browser', 'url': 'https://a.test/', 'title': 'Notes'},
          {'appId': 'browser', 'url': 'about:blank', 'title': 'Browser'},
        ],
      },
    );
    addTearDown(f.w.dispose);
    await f.w.start();
    expect(f.w.tabs.skip(1).map((tab) => tab.title), [
      'twitch.tv',
      'github.com',
      'Notes',
      'Browser',
    ]);
  });
  test('tabs are saved as they change and reopen on the next start', () async {
    final first = Fixture();
    addTearDown(first.w.dispose);
    await first.w.start();
    final room = await first.w.openApp(first.w.apps[1]);
    first.w.newTab();
    await first.w.openApp(first.w.apps[0]);
    first.w.select(room);
    expect(first.stored.last['tabs'][0]['context'], {
      'viewId': 'room',
      'state': {'zone': 'work'},
    });
    final next = Fixture(
      session: jsonDecode(jsonEncode(first.stored.last)) as Json,
    );
    addTearDown(next.w.dispose);
    await next.w.start();
    expect(next.w.tabs.map((tab) => tab.appId), ['room-layout', 'browser']);
    expect(next.w.active!.appId, 'room-layout');
    expect(next.w.pendingSession, isNull);
    // Tab search knows a restored tab by its id; its title shows unloaded.
    expect(next.w.tabs.map((tab) => tab.id), first.w.tabs.map((tab) => tab.id));
    (first.w.tabs[1].page as FakePage).title = 'Desk news';
    first.w.changed();
    final third = Fixture(
      session: jsonDecode(jsonEncode(first.stored.last)) as Json,
    );
    addTearDown(third.w.dispose);
    await third.w.start();
    expect((third.w.tabs[1].title, third.w.tabs[1].page), ('Desk news', null));
    third.w.select(third.w.tabs[1]);
    await third.w.tabs[1].reloading;
    expect(
      (third.w.tabs[1].page as FakePage).spec.startPage,
      isFalse,
      reason: 'Back in a restored tab never reaches a start page',
    );
  });
  test(
    'a saved tab that cannot load stays, a VPN tab loads on the VPN',
    () async {
      final first = Fixture();
      addTearDown(first.w.dispose);
      await first.w.start();
      await first.w.openApp(first.w.apps[0]);
      await first.w.toggleVpn();
      first.w.newTab();
      await first.w.openApp(first.w.apps[0]);
      FakePage.navigateError = StateError('The VPN route failed.');
      addTearDown(() => FakePage.navigateError = null);
      final next = Fixture(
        session: jsonDecode(jsonEncode(first.stored.last)) as Json,
      );
      addTearDown(next.w.dispose);
      await next.w.start();
      // The shown tab stays with its error and address; the VPN tab loads,
      // on the VPN, when shown.
      expect(next.w.tabs.map((tab) => tab.vpn), [true, false]);
      final [vpn, shown] = next.w.tabs;
      expect(shown.error, contains('The VPN route failed.'));
      expect(shown.address, 'https://example.com/desk');
      expect(vpn.page, isNull);
      FakePage.navigateError = null;
      next.w.select(vpn);
      await vpn.reloading;
      expect((vpn.page as FakePage).spec.vpn, isTrue);
    },
  );
  test('saved tabs open at once; only the saved active tab loads, others when shown', () async {
    final f = Fixture(
      session: {
        'active': 1,
        'tabs': [
          {'appId': 'browser', 'url': 'https://example.com/desk'},
          {
            'appId': 'room-layout',
            'context': {
              'viewId': 'room',
              'state': {'zone': 'work'},
            },
          },
          {'appId': 'browser', 'url': 'about:blank'},
          {'appId': 'research', 'source': deskReport},
        ],
      },
    );
    addTearDown(f.w.dispose);
    f.w.conversationId = 'conversation';
    final hold = f.holdPages = Completer<void>();
    final starting = f.w.start();
    await pumpEventQueue();
    expect(f.w.tabs.map((tab) => tab.appId), [
      'browser',
      'room-layout',
      'browser',
      'research',
    ]);
    final report = f.w.tabs[3];
    expect(report.title, 'Desk report');
    expect(f.pages.map((page) => page.spec.id), [f.w.tabs[1].id]);
    expect(f.w.active, same(f.w.tabs[1]));
    expect(f.stored, isEmpty, reason: 'the previous tabs stay saved');
    expect(f.w.snapshot, isNotNull, reason: 'chat loads without the tabs');
    final chosen = f.w.tabs[2];
    f.w.select(chosen);
    hold.complete();
    await starting;
    expect(f.w.pendingSession, isNull);
    expect(f.w.active, same(chosen));
    expect(f.w.tabs.length, 4);
    expect((f.w.tabs[1].page as FakePage).lastCommand!['intent']['state'], {
      'zone': 'work',
    });
    expect((f.w.tabs[0].page, report.page), (null, null));
    expect(f.stored.last['tabs'][0]['url'], 'https://example.com/desk');
    expect(f.stored.last['tabs'][3]['source'], deskReport);
    f.w.select(report);
    await report.reloading;
    expect(report.report, isNotNull);
    expect((report.page as FakePage).spec.report, same(report.report));
  });
  test(
    'split tabs are saved with the tabs and reopen on the next start',
    () async {
      final first = Fixture();
      addTearDown(first.w.dispose);
      await first.w.start();
      final room = await first.w.openApp(first.w.apps[1]);
      final browser = await first.w.openApp(first.w.apps[0]);
      final second = await first.w.openApp(first.w.apps[0]);
      first.w.dropInSplit(room, second, SplitSide.right);
      first.w.dropInSplit(browser, room, SplitSide.bottom);
      first.w.shownSplit!.layout.fraction = .3;
      first.w.changed();
      final saved = jsonDecode(jsonEncode(first.stored.last)) as Json;
      expect(saved['active'], 3);
      expect(saved['tabs'][3], {
        'id': first.w.shownSplit!.id,
        'split': {
          'axis': 'horizontal',
          'fraction': .3,
          'panes': [
            2,
            {
              'axis': 'vertical',
              'fraction': .5,
              'panes': [0, 1],
            },
          ],
        },
        'focus': 1,
      });

      final next = Fixture(session: saved);
      addTearDown(next.w.dispose);
      await next.w.start();
      final tabs = next.w.tabs;
      final split = tabs[3] as SplitTab;
      expect(split.id, saved['tabs'][3]['id']);
      expect(next.w.shownSplit, split);
      expect(split.layout.tabs, [tabs[2], tabs[0], tabs[1]]);
      expect(split.layout.fraction, .3);
      expect(next.w.active, tabs[1]);
      expect(
        tabs.take(3).map((tab) => tab.page),
        everyElement(isNotNull),
        reason: 'every pane of the shown split loads',
      );

      final failed = Fixture(session: saved)..appDown = true;
      addTearDown(failed.w.dispose);
      await failed.w.start();
      final kept = failed.w.tabs;
      expect(kept[0].error, contains('App is down.'));
      expect((kept[3] as SplitTab).layout.tabs, [
        kept[2],
        kept[0],
        kept[1],
      ], reason: 'a tab that failed keeps its pane');
    },
  );
  test('reconnect fills a split saved before a pane it retries', () async {
    // Newest tab first saves a new split tab ahead of its panes.
    final f = Fixture(
      session: {
        'active': 0,
        'tabs': [
          {
            'split': {
              'axis': 'horizontal',
              'fraction': .5,
              'panes': [1, 2],
            },
            'focus': 2,
          },
          {
            'appId': 'room-layout',
            'context': {
              'viewId': 'room',
              'state': {'zone': 'work'},
            },
          },
          {'appId': 'browser', 'url': 'https://example.com/desk'},
        ],
      },
    )..configApps = [apps[1]];
    addTearDown(f.w.dispose);
    await f.w.start();
    expect(f.w.tabs.map((tab) => tab.appId), ['room-layout']);
    expect(f.w.pendingSession, isNotNull, reason: 'the Browser is retried');

    f.configApps = [...apps];
    await f.w.start();
    expect(f.w.error, isNull);
    expect(f.w.pendingSession, isNull);
    final tabs = f.w.tabs;
    expect(tabs.map((tab) => tab.appId), ['room-layout', null, 'browser']);
    expect((tabs[1] as SplitTab).layout.tabs, [tabs[0], tabs[2]]);
    expect(f.stored.last['tabs'][1]['split']['panes'], [0, 2]);
  });
  test('reconnect does not bring back a split tab the user closed', () async {
    final f = Fixture(
      session: {
        'active': 3,
        'tabs': [
          {'appId': 'browser', 'url': 'about:blank'},
          {'appId': 'research', 'source': deskReport},
          {
            'appId': 'room-layout',
            'context': {
              'viewId': 'room',
              'state': {'zone': 'work'},
            },
          },
          {
            'split': {
              'axis': 'horizontal',
              'fraction': .5,
              'panes': [0, 1],
            },
            'focus': 1,
          },
        ],
      },
    )..configApps = [apps[0], apps[2]];
    addTearDown(f.w.dispose);
    await f.w.start();
    expect(f.w.tabs.map((tab) => tab.appId), ['browser', 'research', null]);
    expect(f.w.shownSplit!.layout.tabs, f.w.tabs.take(2));
    expect(f.w.active, f.w.tabs[1]);
    f.w.closeTab(f.w.shownSplit!);
    f.configApps = [...apps];
    await f.w.start();
    expect(f.w.tabs.map((tab) => tab.appId), [
      'browser',
      'research',
      'room-layout',
    ]);
  });
}
