import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/pages/browser_route.dart';
import 'package:relay_flutter/workspace.dart';

import 'support/fake_page.dart';
import 'support/fixture.dart';

const desk = 'https://example.com/desk', next = 'https://example.org/next';

void main() {
  tearDown(() {
    FakePage.navigateError = FakePage.answerError = null;
    debugDefaultTargetPlatformOverride = null;
  });

  Future<(Fixture, WorkspaceTab)> start() async {
    final f = Fixture();
    addTearDown(f.w.dispose);
    await f.w.loadConfig();
    return (f, await f.w.openApp(f.w.apps[0]));
  }

  /// [tab] has no page, and keeps [url] to load, also in the saved session.
  void expectKept(Fixture f, WorkspaceTab tab, String url) {
    expect((tab.page, tab.address, tab.reloadFailed), (null, url, true));
    expect(tab.error, contains(url));
    expect(f.w.error, isNotNull);
    final saved = f.w.session()['tabs'] as List;
    expect(saved[f.w.tabs.indexOf(tab)]['url'], url);
  }

  /// Shown again with the network back, [tab] loads [url].
  Future<void> expectLoadsAgain(Fixture f, WorkspaceTab tab, String url) async {
    FakePage.navigateError = FakePage.answerError = null;
    f.holdPages = null;
    f.w.select(tab);
    await pumpEventQueue();
    expect((tab.page! as FakePage).navigated, ['restore $url']);
    expect((tab.unloaded, tab.error), (null, null));
    expect(f.w.error, isNull, reason: 'the banner spoke of this load');
  }

  // A site's name is looked up before its page leaves for it; a web view that
  // cannot be set up fails before that.
  for (final (name, fail) in <(String, void Function(Fixture))>[
    ('the network is down', (f) => FakePage.navigateError = 'No network'),
    ('the VPN does not answer', (f) => FakePage.answerError = 'No answer'),
    (
      'the web view fails',
      (f) => f.holdPages = Completer<void>()
        ..future.ignore()
        ..completeError('No web view'),
    ),
  ]) {
    group('while $name', () {
      test('a network switch keeps the address and the network', () async {
        final (f, tab) = await start();
        final title = (tab.page! as FakePage).title = 'Desk';
        fail(f);
        await f.w.toggleVpn();
        expectKept(f, tab, desk);
        expect((tab.vpn, tab.title), (true, title));
        await expectLoadsAgain(f, tab, desk);
        expect((tab.page! as FakePage).spec.vpn, isTrue);
      });

      test('a link opened in a new tab keeps its address', () async {
        final (f, opener) = await start();
        fail(f);
        await f.w.openInNewTab(
          opener.id,
          next,
          vpn: false,
          local: false,
          show: false,
        );
        final tab = f.w.tabs[1];
        expectKept(f, tab, next);
        await expectLoadsAgain(f, tab, next);
      });

      test('an address typed in an unloaded tab stays to load again', () async {
        final (f, tab) = await start();
        await f.w.openApp(f.w.apps[1]);
        f.w.unload(tab);
        fail(f);
        f.w.select(tab);
        await pumpEventQueue();
        expect(tab.reloadFailed, isTrue);
        await f.w.openTyped('example.org/next');
        expectKept(f, tab, next);
        await expectLoadsAgain(f, tab, next);
      });

      test('an address typed in a new tab keeps it', () async {
        final (f, first) = await start();
        fail(f);
        await f.w.openTyped('example.org/next', newTab: true);
        final tab = f.w.active!;
        expect(tab, isNot(first));
        expectKept(f, tab, next);
        await expectLoadsAgain(f, tab, next);
      });

      test('an address typed over the start page keeps it', () async {
        final (f, tab) = await start();
        (tab.page! as FakePage).url = 'about:blank';
        fail(f);
        await f.w.openTyped('example.org/next');
        expectKept(f, tab, next);
        await expectLoadsAgain(f, tab, next);
      });
    });
  }

  test(
    'a page that failed but shows something, as a site\'s error, stays',
    () async {
      final (f, opener) = await start();
      final opened = f.w.openInNewTab(
        opener.id,
        next,
        vpn: false,
        local: false,
        show: true,
      );
      final tab = f.w.active!, page = tab.page! as FakePage;
      page.slow = Completer<void>();
      await pumpEventQueue();
      page
        ..startLoad()
        ..endLoad(failed: true)
        ..empty = false
        ..slow!.completeError('Answered 403');
      await opened;
      expect((tab.page, tab.address, tab.error), (page, next, null));
      expect(tab.unloaded, isNull);
      expect(f.w.error, 'Answered 403');
    },
  );

  // Windows names a page's address only once the site has answered.
  test(
    'a page whose site is slow to answer stays and has its address',
    () async {
      final (f, opener) = await start();
      final opened = f.w.openInNewTab(
        opener.id,
        next,
        vpn: false,
        local: false,
        show: true,
      );
      final tab = f.w.active!, page = tab.page! as FakePage;
      page.slow = Completer<void>();
      await pumpEventQueue();
      page.url = 'about:blank';
      page.slow!.completeError(TimeoutException('Slow'));
      await opened;
      expect((tab.page, tab.address, tab.error), (page, next, null));
      expect(f.w.session()['tabs'][1]['url'], next);
      page.url = '$next/moved';
      expect(tab.address, '$next/moved');
    },
  );

  test(
    'a tab saved while its new page is still empty keeps its address',
    () async {
      final (f, tab) = await start();
      final hold = f.holdPages = Completer<void>();
      final switched = f.w.toggleVpn();
      await pumpEventQueue();
      expect(tab.page!.url, 'about:blank');
      expect(tab.address, desk);
      expect(f.w.session()['tabs'][0]['url'], desk);
      hold.complete();
      await switched;
      expect(tab.route, BrowserRoute.vpn);
    },
  );

  test('a tab unloaded while its page loads keeps the address', () async {
    final (f, opener) = await start();
    final opened = f.w.openInNewTab(
      opener.id,
      next,
      vpn: false,
      local: false,
      show: false,
    );
    final tab = f.w.tabs[1], page = tab.page! as FakePage;
    page.slow = Completer<void>();
    await pumpEventQueue();
    expect(f.w.unload(tab), isTrue);
    page.slow!.complete();
    await opened;
    expect((tab.page, tab.unloaded?.url, tab.error), (null, next, null));
  });

  test('an address typed before the start page is there is not disturbed by '
      'it', () async {
    final (f, _) = await start();
    final ready = f.holdPages = Completer<void>();
    final opened = f.w.openApp(f.w.apps[0]);
    final tab = f.w.active!;
    (tab.page! as FakePage).url = 'about:blank';
    f.holdPages = null;
    await f.w.openTyped('example.org/next');
    final page = tab.page! as FakePage;
    expect(page.navigated, ['example.org/next']);
    // A closed page never gets ready, so its wait runs out.
    ready.completeError(TimeoutException('Start page'));
    expect(await opened, tab);
    expect((tab.page, tab.error, f.w.error), (page, null, null));
  });

  test('of two addresses typed in a new tab only the last counts', () async {
    final (f, _) = await start();
    f.history.clear();
    final ready = f.holdPages = Completer<void>();
    final first = f.w.openTyped('example.org/next', newTab: true);
    await pumpEventQueue();
    f.holdPages = null;
    FakePage.navigateError = 'No network';
    await f.w.openTyped('example.net');
    final failure = f.w.error;
    expect(failure, contains('https://example.net'));
    ready.complete();
    await first;
    await pumpEventQueue();
    expect(f.w.error, failure);
    expect(f.history.where((call) => call.contains('typed')), isEmpty);
  });

  for (final fails in [true, false]) {
    for (final typedFirst in [true, false]) {
      test(
        'a tab whose reload ${fails ? 'fails' : 'ends'} stays on VPN, with '
        'an address typed ${typedFirst ? 'before' : 'after'} the switch',
        () async {
          final (f, tab) = await start();
          await f.w.openApp(f.w.apps[1]);
          f.w.unload(tab);
          final reload = f.holdPages = Completer<void>();
          f.w.select(tab);
          await pumpEventQueue();
          expect(tab.reloading, isNotNull);
          f.holdPages = null;
          final asked = [
            if (typedFirst) f.w.openTyped('example.net'),
            f.w.toggleVpn(),
            if (!typedFirst) f.w.openTyped('example.net'),
          ];
          await pumpEventQueue();
          fails ? reload.completeError('No web view') : reload.complete();
          await Future.wait(asked);
          expect((tab.vpn, tab.address), (true, 'https://example.net'));
          expect((tab.page! as FakePage).spec.vpn, isTrue);
          expect((tab.error, f.w.error), (null, null));
        },
      );
    }
  }

  test(
    'a network switch that a typed address replaced leaves its error',
    () async {
      final (f, tab) = await start();
      final ready = f.holdPages = Completer<void>();
      final switched = f.w.toggleVpn();
      await pumpEventQueue();
      f.holdPages = null;
      FakePage.navigateError = 'No network';
      await f.w.openTyped('example.org/next');
      ready.complete();
      await switched;
      expect(f.w.error, contains(next));
      expect((tab.address, tab.reloadFailed), (next, true));
    },
  );

  test(
    'an app tab closed while it opens a report says the tab changed',
    () async {
      final (f, _) = await start();
      final ready = f.holdPages = Completer<void>();
      final opened = f.w.openReportAttempt({
        'appId': f.w.apps[1].id,
        'intent': {'viewId': 'room'},
      });
      await pumpEventQueue();
      f.w.closeTab(f.w.active!);
      ready.complete();
      await expectLater(
        opened,
        throwsA(predicate((e) => '$e'.contains('The selected tab changed.'))),
      );
    },
  );

  test('a load that another one replaced does not end it', () async {
    debugDefaultTargetPlatformOverride = TargetPlatform.macOS;
    final (f, tab) = await start();
    final stuck = f.holdPages = Completer<void>();
    final switched = f.w.toggleVpn();
    await pumpEventQueue();
    final before = tab.page! as FakePage;
    final hold = f.holdPages = Completer<void>();
    // A local address needs a page of its own.
    final typed = f.w.openTyped('http://localhost:5173/');
    await pumpEventQueue();
    final after = tab.page! as FakePage;
    expect((before.disposed, tab.route), (true, BrowserRoute.local));
    stuck.completeError('Closed');
    await switched;
    expect((tab.page, tab.address), (after, 'http://localhost:5173/'));
    expect((tab.error, f.w.error), (null, null));
    hold.complete();
    await typed;
    expect(after.navigated, ['http://localhost:5173/']);
    expect(tab.unloaded, isNull);
  });

  test('an address typed while a link still loads takes its place', () async {
    final (f, opener) = await start();
    final link = f.holdPages = Completer<void>();
    final opened = f.w.openInNewTab(
      opener.id,
      next,
      vpn: false,
      local: false,
      show: true,
    );
    final tab = f.w.active!;
    f.holdPages = null;
    f.history.clear();
    await f.w.openTyped('example.net');
    link.completeError('No network');
    await opened;
    expect((tab.page! as FakePage).navigated, ['example.net']);
    expect((tab.address, tab.error), ('https://example.net', null));
    expect(f.w.error, isNull);
    await pumpEventQueue();
    expect(f.history, [
      'POST /api/browser-history/typed {"url":"https://example.net"}',
    ]);
  });

  test('an address typed over a slow page is not undone by it', () async {
    final (f, opener) = await start();
    final opened = f.w.openInNewTab(
      opener.id,
      next,
      vpn: false,
      local: false,
      show: true,
    );
    final tab = f.w.active!, page = tab.page! as FakePage;
    final slow = page.slow = Completer<void>();
    await pumpEventQueue();
    page.slow = null;
    FakePage.answerError = 'No answer';
    await f.w.openTyped('example.net');
    slow.completeError(TimeoutException('Slow'));
    await opened;
    expect(tab.address, 'https://example.net');
    expect(f.w.error, contains('No answer'));
  });

  test('a tab closed while it loads to be read says it is closed', () async {
    final (f, tab) = await start();
    await f.w.openApp(f.w.apps[1]);
    f.w.unload(tab);
    final hold = f.holdPages = Completer<void>();
    final read = f.w.browserTab(tab.id);
    await pumpEventQueue();
    f.w.closeTab(tab);
    hold.complete();
    await expectLater(
      read,
      throwsA(predicate((e) => '$e'.contains('browser tab is closed'))),
    );
  });
}
