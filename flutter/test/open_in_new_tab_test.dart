import 'package:flutter_test/flutter_test.dart';

import 'support/fake_page.dart';
import 'support/fixture.dart';

void main() {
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
        show: false,
      );
      await f.w.openInNewTab(
        opener.id,
        'https://b.example/',
        vpn: false,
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
      show: true,
    );
    expect(f.w.active, isNot(opener));
    expect(f.w.active!.vpn, isTrue);
    expect((f.w.active!.page! as FakePage).spec.vpn, isTrue);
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
      await f.w.openInNewTab(opener.id, url, vpn: false, show: true);
    }
    expect(f.w.tabs, hasLength(count));
    expect(f.w.active, opener);
  });
}
