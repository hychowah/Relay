import 'dart:async';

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
  const next = 'https://example.test/chat?view=more';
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

  for (final timing in ['before start', 'after start', 'during read']) {
    testWidgets(
      'the previous finish cannot complete an agent navigation ($timing)',
      (tester) async {
        await restore(tester);
        final controller = platform.controller;
        controller.load = {'address': address, 'state': 'interactive'};
        await tester.pump(const Duration(seconds: 30));

        final read = Completer<void>();
        if (timing == 'during read') {
          controller.holdRead = read.future;
          controller.delegate.finished(address);
          await tester.pump();
        }
        String? status;
        final result = tab.loadedPage!
            .presentOnCurrentView({
              'id': 'show',
              'intent': {
                'viewId': 'browser',
                'state': {'url': next},
              },
            })
            .then((reply) => status = reply['status']);
        await tester.pump();
        if (timing == 'before start') {
          controller.delegate.finished(address);
          await tester.pump();
          expect(status, isNull);
        }
        controller.delegate.started(next);
        if (timing == 'after start') controller.delegate.finished(address);
        read.complete();
        await tester.pump();
        expect(status, isNull);
        expect(tab.address, next);
        expect(tab.loadedPage!.browser!.loadProgress.value, isNotNull);

        controller
          ..location = next
          ..delegate.finished(next);
        await tester.pump();
        expect(await result, 'applied');
      },
    );
  }

  Future<TestController> loaded(WidgetTester tester) async {
    await restore(tester);
    final controller = platform.controller;
    controller.delegate.finished(address);
    await tester.pump();
    expect(tab.loadedPage!.context!['generation'], 1);
    return controller;
  }

  testWidgets(
    'a command is stale after another page starts since the last read',
    (tester) async {
      final controller = await loaded(tester);
      controller
        ..location = next
        ..delegate.started(next);
      await tester.pump();
      final result = await tab.loadedPage!.presentOnCurrentView({
        'id': 'show',
        'intent': {'viewId': 'browser'},
      });
      expect(result['status'], 'stale');
      tab.dropPage();
    },
  );

  testWidgets(
    'a different typed address can be interactive before it finishes',
    (tester) async {
      final controller = await loaded(tester);
      final typed = workspace.openTyped(next);
      await tester.pump();
      controller
        ..location = next
        ..delegate.started(next)
        ..load = {'address': next, 'state': 'interactive'};
      await tester.pump(const Duration(seconds: 30));
      await typed;
      expect(workspace.error, isNull);
      expect(tab.address, next);
      controller.delegate.finished(next);
      await tester.pump();
    },
  );

  for (final (name, target, failed) in [
    ('a reload', address, false),
    ('another address', next, false),
    ('a reload after a failed link', address, true),
  ]) {
    testWidgets('the previous document cannot confirm $name', (tester) async {
      final controller = await loaded(tester);
      if (failed) {
        controller.delegate.started(next);
        tab.loadedPage!.browser!.endLoad(failed: true);
      }
      final typed = workspace.openTyped(target);
      await tester.pump();
      controller
        ..delegate.started(target)
        ..load = {'address': address, 'state': 'complete'};
      await tester.pump(const Duration(seconds: 30));
      await typed;
      expect(workspace.error, contains('no answer in 30 s'));
      tab.dropPage();
    });
  }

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
