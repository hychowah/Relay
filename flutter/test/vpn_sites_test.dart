import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/pages/vpn_sites.dart';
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

  test('a tab the agent could not move to VPN keeps its address', () async {
    SharedPreferences.setMockInitialValues({
      'vpnSites': ['example.org'],
    });
    final f = Fixture(vpnPrefs: await SharedPreferences.getInstance())
      ..current = 'c';
    addTearDown(f.w.dispose);
    await f.w.start();
    final tab = await f.w.openApp(f.w.apps[0]);
    await f.w.openTyped('https://other.test/');
    final hold = f.holdPages = Completer<void>();
    f.commands = [
      {
        ...f.command('show', 'browser'),
        'intent': {
          'viewId': 'browser',
          'state': {'url': 'example.org/a'},
        },
      },
    ];
    final asked = f.w.refresh();
    await pumpEventQueue();
    (tab.page! as FakePage).url = 'about:blank';
    expect(tab.address, 'https://other.test/');
    hold.completeError('No web view');
    await asked;
    await pumpEventQueue();
    expect(f.acks.single['status'], 'failed');
    expect((tab.page, tab.address), (null, 'https://other.test/'));
    expect((tab.vpn, tab.reloadFailed), (true, true));
  });

  test('an agent view does not follow a user who switched VPN off', () async {
    SharedPreferences.setMockInitialValues({
      'vpnSites': ['example.org'],
    });
    final f = Fixture(vpnPrefs: await SharedPreferences.getInstance())
      ..current = 'c';
    addTearDown(f.w.dispose);
    await f.w.start();
    final tab = await f.w.openApp(f.w.apps[0]);
    final hold = f.holdPages = Completer<void>();
    f.commands = [
      {
        ...f.command('show', 'browser'),
        'intent': {
          'viewId': 'browser',
          'state': {'url': 'example.org/a'},
        },
      },
    ];
    final asked = f.w.refresh();
    await pumpEventQueue();
    expect(tab.vpn, isTrue);
    f.holdPages = null;
    await f.w.toggleVpn();
    hold.complete();
    await asked;
    await pumpEventQueue();
    expect((tab.vpn, (tab.page! as FakePage).lastCommand), (false, null));
    expect(f.acks.single['status'], 'stale');
  });
}
