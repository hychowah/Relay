import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/pages/browser_route.dart';
import 'package:relay_flutter/pages/page_surface.dart';
import 'package:relay_flutter/pages/web_page.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/workspace.dart';
import 'package:webview_flutter_platform_interface/webview_flutter_platform_interface.dart';

import 'support/web_platform.dart';

void main() {
  const address = 'https://example.test/chat?view=notes#page';
  late TestWebPlatform platform;
  late Workspace workspace;
  late WorkspaceTab tab;

  Future<void> restore(WidgetTester tester) async {
    WebViewPlatform.instance = platform = TestWebPlatform();
    workspace = Workspace(
      api: RelayApi(Uri.parse('http://relay.test')),
      deviceId: 'device',
      pages: createWebPage,
      saveConversation: (_) async {},
    );
    addTearDown(workspace.dispose);
    tab = WorkspaceTab(
      appId: 'browser',
      isBrowser: true,
      route: BrowserRoute.vpn,
    )..unloaded = const UnloadedPage(title: 'Chat', url: address);
    workspace.tabs.add(tab);
    workspace.select(tab);
    await tester.pump();
    platform.controller
      ..location = address
      ..delegate.started(address);
  }

  testWidgets(
    'restoring keeps an interactive VPN page until its files finish',
    (tester) async {
      await restore(tester);
      final page = tab.page!;
      final controller = platform.controller;
      controller.load = {'address': address, 'state': 'interactive'};
      await tester.pump(const Duration(seconds: 30));
      expect(tab.error, isNull);
      expect(tab.loadedPage, same(page));
      expect(page.browser!.loadProgress.value, isNotNull);

      controller.delegate.finished(address);
      await tester.pump();
      expect(page.browser!.loadProgress.value, isNull);
      expect(tab.loadedPage!.title, 'YouTube');
    },
  );

  testWidgets('the restored view is current before its first full read', (
    tester,
  ) async {
    await restore(tester);
    platform.controller.load = {'address': address, 'state': 'complete'};
    await tester.pump(const Duration(seconds: 30));
    final result = await tab.loadedPage!.presentOnCurrentView({
      'id': 'show',
      'intent': {'viewId': 'browser'},
    });
    expect(result['status'], 'applied');
    tab.dropPage();
  });

  testWidgets('an unresponsive web view cannot hold the retry open', (
    tester,
  ) async {
    await restore(tester);
    await tester.pump(const Duration(seconds: 32));
    expect(tab.reloadFailed, isTrue);
    expect(tab.address, address);
  });

  for (final (name, url, state) in [
    ('a blank page', 'about:blank', 'complete'),
    (
      'a different query',
      'https://example.test/chat?view=other',
      'interactive',
    ),
    ('an unfinished document', address, 'loading'),
  ]) {
    testWidgets('a restore still times out over $name', (tester) async {
      await restore(tester);
      platform.controller.load = {'address': url, 'state': state};
      await tester.pump(const Duration(seconds: 30));
      expect(tab.error, contains('no answer in 30 s'));
      expect(tab.page, isNull);
      expect(tab.address, address);
    });
  }

  testWidgets('the agent must still wait for a fresh page to finish', (
    tester,
  ) async {
    WebViewPlatform.instance = platform = TestWebPlatform();
    final page = createWebPage(
      PageSpec(
        id: 'tab',
        appId: 'browser',
        name: 'Browser',
        sessionId: 'session',
        relayOrigin: Uri.parse('http://relay.test'),
        startPage: false,
        route: BrowserRoute.vpn,
      ),
      (_) {},
    );
    addTearDown(page.dispose);
    await tester.pump();
    final result = page.presentOnCurrentView({
      'id': 'show',
      'intent': {
        'viewId': 'browser',
        'state': {'url': address},
      },
    });
    final check = expectLater(
      result,
      throwsA(predicate((e) => '$e'.contains('no answer in 30 s'))),
    );
    await tester.pump();
    platform.controller
      ..load = {'address': address, 'state': 'interactive'}
      ..location = address
      ..delegate.started(address);
    await tester.pump(const Duration(seconds: 30));
    await check;
  });
}
