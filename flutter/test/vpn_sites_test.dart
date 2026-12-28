import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/pages/vpn_sites.dart';
import 'package:relay_flutter/workspace.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/fake_page.dart';
import 'support/fixture.dart';

void main() {
  Future<VpnSites> sites(
    Future<http.Response> Function(http.Request) server, {
    List<String> saved = const ['example.org'],
  }) async {
    SharedPreferences.setMockInitialValues({'vpnSites': saved});
    return VpnSites(
      RelayApi(Uri.parse('http://localhost:3250'), client: MockClient(server)),
      await SharedPreferences.getInstance(),
    );
  }

  test('the saved list covers its sites and their subdomains until the '
      'backend answers, and stays when the backend cannot', () async {
    var answer = http.Response('Offline', 503);
    final list = await sites((_) async => answer);
    expect(list.covers(Uri.parse('https://news.Example.org./a')), isTrue);
    expect(list.covers(Uri.parse('https://badexample.org/')), isFalse);
    await list.refresh();
    expect(list.sites, ['example.org']);

    answer = http.Response(
      jsonEncode({
        'sites': ['example.net'],
      }),
      200,
    );
    await list.refresh();
    expect(list.covers(Uri.parse('https://example.org/')), isFalse);
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getStringList('vpnSites'), ['example.net']);
  });

  test('a page leaves once when it enters a listed site from elsewhere, '
      'and loads nothing after', () async {
    final list = await sites((_) async => http.Response('Offline', 503));
    final left = <String>[];
    final gate = list.gate(left.add);

    // Relay's own load, and links within the site it reached, stay.
    gate.loading('https://example.org/');
    expect(gate.leaves('https://www.example.org/b'), isFalse);
    expect(gate.leaves('https://other.test/'), isFalse);

    expect(gate.leaves('https://example.org/c'), isTrue);
    expect(left, isEmpty, reason: 'the page answers its own check first');
    await pumpEventQueue();
    expect(left, ['https://example.org/c']);
    expect(gate.leaves('https://other.test/'), isTrue);
    // The blank page a closed page loads to stop is no web load.
    expect(gate.leaves('about:blank'), isFalse);
    await pumpEventQueue();
    expect(left, hasLength(1));
  });
  test(
    'an address on a VPN site opens in a VPN tab, which stays VPN',
    () async {
      SharedPreferences.setMockInitialValues({
        'vpnSites': ['example.org'],
      });
      final f = Fixture(vpnPrefs: await SharedPreferences.getInstance());
      addTearDown(f.w.dispose);
      await f.w.start();
      final tab = await f.w.openApp(f.w.apps[0]);
      expect((tab.page as FakePage).spec.vpnGate, isNotNull);

      await f.w.openTyped('news.example.org/a');
      final vpn = tab.page as FakePage;
      expect(vpn.spec.vpn && vpn.spec.vpnGate == null, isTrue);
      expect(vpn.navigated, ['news.example.org/a']);
      await pumpEventQueue();
      expect(
        f.history.last,
        'POST /api/browser-history/typed {"url":"https://news.example.org/a"}',
      );
      await f.w.openTyped('other.test');
      expect(tab.page, same(vpn));

      await f.w.openInNewTab(
        tab.id,
        'https://example.org/',
        vpn: false,
        local: false,
        show: true,
      );
      expect(f.w.active!.vpn, isTrue);
    },
  );
  test('a normal page entering a VPN site moves its own tab to VPN, and a '
      'restored tab keeps its saved route', () async {
    SharedPreferences.setMockInitialValues({
      'vpnSites': ['example.org'],
    });
    final f = Fixture(
      vpnPrefs: await SharedPreferences.getInstance(),
      session: {
        'active': 0,
        'tabs': [
          {'id': 'saved', 'appId': 'browser', 'url': 'https://example.org/'},
          {'id': 'other', 'appId': 'browser', 'url': 'https://other.test/'},
        ],
      },
    );
    addTearDown(f.w.dispose);
    await f.w.start();
    final saved = f.w.tabs[0], other = f.w.tabs[1];
    expect((saved.page as FakePage).spec.vpn, isFalse);

    f.w.select(other);
    await pumpEventQueue();
    final page = other.page as FakePage;
    f.w.select(saved);
    expect(page.spec.vpnGate!.leaves('https://example.org/x'), isTrue);
    await pumpEventQueue();
    expect(page.disposed, isTrue);
    expect((other.page as FakePage).spec.vpn, isTrue);
    expect((other.page as FakePage).navigated, ['https://example.org/x']);
    expect(f.w.active, same(saved));
  });
  test('a listed site the agent opens moves a normal tab to VPN first, '
      'and the view loads it there', () async {
    SharedPreferences.setMockInitialValues({
      'vpnSites': ['example.org'],
    });
    final f = Fixture(vpnPrefs: await SharedPreferences.getInstance())
      ..current = 'c'
      ..reportStartPage = true;
    addTearDown(f.w.dispose);
    await f.w.start();
    final tab = await f.w.openApp(f.w.apps[0]);
    final before = tab.page as FakePage;
    f.commands = [
      {
        ...f.command('show', 'browser'),
        'intent': {
          'viewId': 'browser',
          'state': {'url': 'example.org/a'},
        },
      },
    ];
    await f.w.refresh();
    final after = tab.page as FakePage;
    expect(before.disposed && before.lastCommand == null, isTrue);
    expect(after.spec.vpn, isTrue);
    expect(after.navigated, isEmpty, reason: 'only the view loads it');
    expect(after.lastCommand!['intent']['state']['url'], 'example.org/a');
    expect(f.acks.single['status'], 'applied');
  });

  group('a page the agent opens in place of the tab\'s own', () {
    const own = 'https://other.test/';
    late Fixture f;
    late WorkspaceTab tab;
    setUp(() async {
      SharedPreferences.setMockInitialValues({
        'vpnSites': ['example.org'],
      });
      f = Fixture(vpnPrefs: await SharedPreferences.getInstance())
        ..current = 'c';
      addTearDown(f.w.dispose);
      addTearDown(() => FakePage.navigateError = FakePage.answerError = null);
      await f.w.start();
      await f.w.openApp(f.w.apps[1]);
      tab = await f.w.openApp(f.w.apps[0]);
      await f.w.openTyped(own);
    });

    /// Runs the agent's command to open [url]; [meanwhile] runs while the
    /// tab's start page, empty as a real one, gets ready.
    Future<void> show(
      String url, {
      required FutureOr<void> Function(Completer<void> ready) meanwhile,
    }) async {
      final ready = f.holdPages = Completer<void>();
      f.commands = [
        {
          ...f.command('show', 'browser'),
          'intent': {
            'viewId': 'browser',
            'state': {'url': url},
          },
        },
      ];
      final asked = f.w.refresh();
      await pumpEventQueue();
      (tab.page! as FakePage).url = 'about:blank';
      expect(tab.address, own, reason: 'until the view loads');
      f.holdPages = null;
      await meanwhile(ready);
      if (!ready.isCompleted) ready.complete();
      await asked;
      await pumpEventQueue();
    }

    test('leaves its address when the tab could not move to VPN', () async {
      await show(
        'example.org/a',
        meanwhile: (ready) {
          f.holdPages = ready;
          ready.completeError('No web view');
        },
      );
      expect(f.acks.single['status'], 'failed');
      expect((tab.page, tab.address), (null, own));
      expect((tab.vpn, tab.reloadFailed), (true, true));
    });

    test('leaves its address when the view did not load', () async {
      await show(
        'example.org/a',
        meanwhile: (_) => (tab.page! as FakePage).result = {
          'status': 'failed',
          'error': 'No answer',
        },
      );
      expect(f.acks.single['status'], 'failed');
      expect((tab.page! as FakePage).navigated, ['restore $own']);
      expect((tab.address, tab.vpn), (own, true));
    });

    test('leaves its address when the view failed on its way', () async {
      await show(
        'example.org/a',
        meanwhile: (_) => FakePage.answerError = 'No answer',
      );
      expect(f.acks.single['status'], 'failed');
      expect((tab.page, tab.address), (null, own));
      expect((tab.vpn, tab.reloadFailed), (true, true));
      expect(f.w.session()['tabs'][1]['url'], own);
    });

    test(
      'leaves its address when the user stops the view on its way',
      () async {
        late FakePage page;
        await show(
          'example.org/a',
          meanwhile: (ready) async {
            page = tab.page! as FakePage..pending = Completer();
            ready.complete();
            await pumpEventQueue();
            page.url = 'https://example.org/a';
            f.w.select(f.w.tabs[0]);
            page.pending!.complete({'status': 'stale'});
          },
        );
        expect(page.disposed, isTrue);
        expect((tab.page, tab.address), (null, own));
      },
    );

    test('leaves its address when the user went to another tab', () async {
      await show('example.org/a', meanwhile: (_) => f.w.select(f.w.tabs[0]));
      expect(f.acks.single['status'], 'stale');
      expect((tab.page, tab.address), (null, own));
      expect(f.w.session()['tabs'][1]['url'], own);
      f.w.select(tab);
      await pumpEventQueue();
      expect((tab.page! as FakePage).navigated, ['restore $own']);
    });

    test('does not follow a user who switched VPN off', () async {
      late FakePage switched;
      await show(
        'example.org/a',
        meanwhile: (_) async {
          expect(tab.vpn, isTrue);
          await f.w.toggleVpn();
          switched = tab.page! as FakePage;
        },
      );
      expect((tab.page, tab.vpn), (switched, false));
      expect(switched.lastCommand, isNull);
      expect(switched.navigated, [own]);
      expect(f.acks.single['status'], 'stale');
    });

    Future<void> failOwn(Object? error) async {
      f.w.select(f.w.tabs[0]);
      f.w.unload(tab);
      FakePage.navigateError = error;
      f.w.select(tab);
      await pumpEventQueue();
    }

    test('does not wait for an address that did not load', () async {
      await failOwn('No network');
      expect(tab.reloadFailed, isTrue);
      await show('https://third.test/', meanwhile: (_) {});
      expect(f.acks.single['status'], 'applied');
      final page = tab.page! as FakePage;
      expect(
        page.lastCommand!['intent']['state']['url'],
        'https://third.test/',
      );
      expect(page.navigated, isEmpty, reason: 'only the view loads it');
      expect(tab.address, 'https://third.test/');
      expect((tab.unloaded, tab.error), (null, null));
    });

    test('leaves the address and error when neither loads', () async {
      await failOwn('No network');
      await show(
        'https://third.test/',
        meanwhile: (_) => FakePage.answerError = 'No answer',
      );
      expect(f.acks.single['status'], 'failed');
      expect((tab.page, tab.address, tab.reloadFailed), (null, own, true));
    });

    test('leaves the error of an address typed meanwhile', () async {
      await failOwn('No network');
      late String failure;
      late int pages;
      await show(
        'https://third.test/',
        meanwhile: (_) async {
          await f.w.openTyped('example.net');
          failure = f.w.error!;
          pages = f.pages.length;
        },
      );
      expect(f.acks.single['status'], 'stale');
      expect((f.w.error, tab.error), (failure, failure));
      expect(f.pages, hasLength(pages), reason: 'nothing loads it again');
    });

    test('does not undo a VPN switch made while the tab reloads', () async {
      final ready = f.holdPages = Completer<void>();
      await failOwn(null);
      expect(tab.reloading, isNotNull);
      f.commands = [
        {
          ...f.command('show', 'browser'),
          'intent': {
            'viewId': 'browser',
            'state': {'url': 'https://third.test/'},
          },
        },
      ];
      final asked = f.w.refresh();
      await pumpEventQueue();
      final switched = f.w.toggleVpn();
      f.holdPages = null;
      ready.completeError('No web view');
      await switched;
      await asked;
      expect(f.acks.single['status'], 'stale');
      expect((tab.vpn, tab.address), (true, own));
      expect((tab.page! as FakePage).navigated, [own]);
    });
  });
}
