import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/pages/browser_route.dart';
import 'package:relay_flutter/pages/links.dart';
import 'package:relay_flutter/pages/page_surface.dart';

import 'support/fake_page.dart';
import 'support/fixture.dart';

void main() {
  // The bug recorder listens to the keyboard.
  TestWidgetsFlutterBinding.ensureInitialized();
  test(
    'a link opened behind goes after its opener and the tabs it opened',
    () async {
      final f = Fixture();
      addTearDown(f.w.dispose);
      await f.w.start();
      final opener = await f.w.openApp(f.w.apps[0]);
      final other = await f.w.openApp(f.w.apps[1]);
      f.w.select(opener);
      await f.w.openInNewTab(
        opener.id,
        'https://a.example/',
        vpn: false,
        local: false,
        show: false,
      );
      await f.w.openInNewTab(
        opener.id,
        'https://b.example/',
        vpn: false,
        local: false,
        show: false,
      );
      expect(f.w.active, opener);
      expect(f.w.tabs.indexOf(other), f.w.tabs.length - 1);
      final [first, second] = f.w.tabs.sublist(
        f.w.tabs.indexOf(opener) + 1,
        f.w.tabs.indexOf(other),
      );
      expect((first.page! as FakePage).navigated, ['https://a.example/']);
      expect((second.page! as FakePage).navigated, ['https://b.example/']);
      expect(second.isBrowser && !second.vpn, isTrue);
      expect(
        f.w.unloadable.first,
        other,
        reason: 'a tab opened behind is not the least recently used',
      );
    },
  );

  test('a shown link is selected; a VPN tab opens VPN tabs', () async {
    final f = Fixture();
    addTearDown(f.w.dispose);
    await f.w.start();
    final opener = await f.w.openApp(f.w.apps[0]);
    await f.w.openInNewTab(
      opener.id,
      'https://a.example/',
      vpn: true,
      local: false,
      show: true,
    );
    expect(f.w.active, isNot(opener));
    expect(f.w.active!.vpn, isTrue);
    expect((f.w.active!.page! as FakePage).spec.vpn, isTrue);
    // Back in it never reaches a start page the user did not see.
    expect((f.w.active!.page! as FakePage).spec.startPage, isFalse);
    expect((opener.page! as FakePage).spec.startPage, isTrue);
  });

  test(
    'Android opens a PC link from an app in a local tab and keeps its path',
    () async {
      debugDefaultTargetPlatformOverride = TargetPlatform.android;
      addTearDown(() => debugDefaultTargetPlatformOverride = null);
      final f = Fixture();
      addTearDown(f.w.dispose);
      await f.w.start();
      final app = await f.w.openApp(f.w.apps[1]);
      final url = Uri.parse('http://127.0.0.1:9766/sample-A_1?part=2#form');
      await openLink(url, app.id, f.w.openInNewTab);
      await pumpEventQueue();
      final page = f.w.active!.page! as FakePage;
      expect(page.spec.route, BrowserRoute.local);
      expect(
        await browserUrl(page.navigated.single, page.spec.route),
        Uri.parse('http://relay.localhost:9766/sample-A_1?part=2#form'),
      );
    },
  );

  test('on the Mac only a link the user opened gets a local tab', () async {
    debugDefaultTargetPlatformOverride = TargetPlatform.macOS;
    addTearDown(() => debugDefaultTargetPlatformOverride = null);
    final f = Fixture();
    addTearDown(f.w.dispose);
    await f.w.start();
    final opener = await f.w.openApp(f.w.apps[0]);
    Future<BrowserRoute> open({required bool local}) async {
      await f.w.openInNewTab(
        opener.id,
        'http://localhost:9766/',
        vpn: false,
        local: local,
        show: true,
      );
      return (f.w.active!.page! as FakePage).spec.route;
    }

    // A link in chat or an app's tab; then a public page's link.
    expect(await open(local: true), BrowserRoute.local);
    expect(await open(local: false), BrowserRoute.device);
  });

  test('with Newest tab first a new tab goes to the left end', () async {
    final f = Fixture(newestTabFirst: true);
    addTearDown(f.w.dispose);
    await f.w.start();
    await f.w.openApp(f.w.apps[1]);
    final opener = await f.w.openApp(f.w.apps[0]);
    f.w.select(f.w.tabs.last);
    await f.w.openInNewTab(
      opener.id,
      'https://a.example/',
      vpn: false,
      local: false,
      show: false,
    );
    expect((f.w.tabs.first.page! as FakePage).navigated, [
      'https://a.example/',
    ]);
  });

  test('a page address that is not http or https opens nothing', () async {
    final f = Fixture();
    addTearDown(f.w.dispose);
    await f.w.start();
    final opener = await f.w.openApp(f.w.apps[0]);
    final count = f.w.tabs.length;
    for (final url in ['', 'about:blank', 'javascript:alert(1)']) {
      await f.w.openInNewTab(
        opener.id,
        url,
        vpn: false,
        local: false,
        show: true,
      );
    }
    expect(f.w.tabs, hasLength(count));
    expect(f.w.active, opener);
  });

  test('a tab a page opened closes when its ad blocker says so', () async {
    final f = Fixture();
    addTearDown(f.w.dispose);
    await f.w.start();
    final opener = await f.w.openApp(f.w.apps[0]);
    Future<_Blocking> open({Uri? openedBy}) async {
      final hold = f.holdPages = Completer<void>();
      final opening = f.w.openInNewTab(
        opener.id,
        'https://ad.example/',
        vpn: false,
        local: false,
        show: true,
        openedBy: openedBy,
      );
      await pumpEventQueue();
      final blocking = _Blocking();
      f.pages.last.blocking = blocking;
      hold.complete();
      await opening;
      return blocking;
    }

    final stream = Uri.parse('https://stream.example/race');
    f.w.recorder.start();
    addTearDown(f.w.recorder.stop);
    final popup = await open(openedBy: stream);
    expect(popup.opener, stream);
    // A bug report shows which page opened the tab, and where to.
    final opened = f.w.recorder.events.lastWhere(
      (event) => event['name'] == 'open in new tab',
    );
    expect(opened['url'], 'https://ad.example/');
    expect(opened['openedBy'], '$stream');
    final count = f.w.tabs.length;
    popup.close!();
    expect(f.w.tabs, hasLength(count - 1));
    // Closed already by the person: nothing more happens.
    popup.close!();
    expect(f.w.tabs, hasLength(count - 1));

    // A link from chat or an app's tab is no page's popup.
    final link = await open();
    expect(link.opener, isNull);
  });
}

class _Blocking implements PageBlocking {
  Uri? opener;
  void Function()? close;
  @override
  void openedBy(Uri opener, void Function() close) {
    this.opener = opener;
    this.close = close;
  }

  @override
  void openedTab() {}
  @override
  String? get site => null;
  @override
  bool get on => true;
  @override
  int get blocked => 0;
  @override
  List<String> get blockedLoads => const [];
  @override
  Future<void> toggle() async {}
  @override
  Future<bool> navigating(String url) async => true;
  @override
  void started(String url) {}
  @override
  void dispose() {}
}
