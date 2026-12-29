import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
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

  Future<void> restore(WidgetTester tester, {RelayApi? history}) async {
    WebViewPlatform.instance = platform = TestWebPlatform();
    workspace = Workspace(
      api: RelayApi(Uri.parse('http://relay.test')),
      deviceId: 'device',
      pages: (spec, changed) => createWebPage(spec, changed, history: history),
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

  testWidgets(
    'a typed address can confirm a fresh start time from the web view',
    (tester) async {
      final controller = await loaded(tester);
      final typed = workspace.openTyped(next);
      await tester.pump();
      controller
        ..location = next
        ..delegate.started(next)
        ..load = {
          'address': next,
          'state': 'interactive',
          'timeOrigin': DateTime.now().microsecondsSinceEpoch / 1000,
        };
      await tester.pump(const Duration(seconds: 30));
      await typed;
      expect(workspace.error, isNull);
      expect(tab.address, next);
      tab.dropPage();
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

  const moved = 'https://example.test/chat/new';

  Future<TestController> released(
    WidgetTester tester, {
    RelayApi? history,
  }) async {
    await restore(tester, history: history);
    final controller = platform.controller;
    controller.load = {
      'address': address,
      'state': 'interactive',
      'title': 'My chat',
      'timeOrigin': 10,
      'mark': 'old',
    };
    await tester.pump(const Duration(seconds: 30));
    return controller;
  }

  Future<Json> showNext([String target = next]) =>
      tab.loadedPage!.presentOnCurrentView({
        'id': 'show',
        'intent': {
          'viewId': 'browser',
          'state': {'url': target},
        },
      });

  testWidgets(
    'after the released page finishes a fragment can finish without a start',
    (tester) async {
      final controller = await released(tester);
      controller.delegate.finished(address);
      await tester.pump();
      const fragment = 'https://example.test/chat?view=notes#other';
      var done = false;
      final wait = tab.loadedPage!.browser!
          .navigate(fragment)
          .then((_) => done = true);
      await tester.pump();
      controller
        ..location = fragment
        ..delegate.finished(fragment);
      await tester.pump();
      expect(done, isTrue);
      await wait;
    },
  );

  testWidgets('a cancelled request leaves the displayed page free to finish', (
    tester,
  ) async {
    final controller = await released(tester);
    final result = expectLater(showNext(), throwsStateError);
    await tester.pump();
    tab.loadedPage!.cancel('show');
    await result;
    controller.delegate.finished(address);
    await tester.pump();
    expect(tab.loadedPage!.context?['state']['url'], address);
    expect(tab.loadedPage!.browser!.loadProgress.value, isNull);
  });

  testWidgets('a first start with a blank document is still stale', (
    tester,
  ) async {
    await restore(tester);
    platform.controller.location = 'about:blank';
    await tester.pump();
    final result = await tab.page!.presentOnCurrentView({
      'id': 'show',
      'intent': {'viewId': 'browser'},
    });
    expect(result['status'], 'stale');
    tab.dropPage();
  });

  for (final name in ['the moved page', 'the new start']) {
    testWidgets(
      'a finish naming $name cannot apply a view while the old chat is visible',
      (tester) async {
        final controller = await released(tester);
        controller
          ..location = moved
          ..delegate.urlChange(const UrlChange(url: moved));
        await tester.pump();
        String? status;
        final reply = showNext().then((r) => status = r['status']);
        await tester.pump();
        controller
          ..delegate.started(next)
          ..delegate.finished(name == 'the moved page' ? moved : next);
        await tester.pump();
        expect(status, isNull);
        expect(tab.address, next);
        controller
          ..location = next
          ..delegate.finished(next);
        await tester.pump();
        expect(await reply, 'applied');
      },
    );
  }

  for (final drift in [1, 60000]) {
    testWidgets(
      'clock drift of ${drift}ms cannot make a chat finish another request',
      (tester) async {
        final controller = await released(tester);
        String? status;
        final result = showNext().then((r) => status = r['status']);
        await tester.pump();
        controller
          ..mark = 'old'
          ..timeOrigin = 10 + drift
          ..delegate.finished(address);
        await tester.pump();
        expect(status, isNull);
        expect(await tab.loadedPage!.browser!.read(), isNot(contains('mark')));
        controller
          ..location = next
          ..mark = ''
          ..delegate.started(next)
          ..delegate.finished(next);
        await tester.pump();
        expect(await result, 'applied');
      },
    );
  }

  testWidgets('a same-address replacement has to be a new document', (
    tester,
  ) async {
    final controller = await released(tester);
    String? status;
    final result = showNext(address).then((r) => status = r['status']);
    await tester.pump();
    controller
      ..mark = 'old'
      ..delegate.started(address)
      ..delegate.finished(address);
    await tester.pump();
    expect(status, isNull);
    controller
      ..mark = ''
      ..delegate.finished(address);
    await tester.pump();
    expect(status, 'applied');
    await result;
  });

  testWidgets('a chat changing its own address cannot confirm a typed load', (
    tester,
  ) async {
    final controller = await loaded(tester);
    final typed = workspace.openTyped(next);
    await tester.pump();
    controller
      ..location = moved
      ..delegate.urlChange(const UrlChange(url: moved))
      ..load = {'address': moved, 'state': 'complete', 'timeOrigin': 10};
    await tester.pump(const Duration(seconds: 30));
    await typed;
    expect(workspace.error, contains('no answer in 30 s'));
  });

  testWidgets(
    'a restored tab keeps the document title while waiting for files',
    (tester) async {
      await released(tester);
      expect(tab.title, 'My chat');
      expect((workspace.session()['tabs'] as List).single['title'], 'My chat');
      tab.dropPage();
    },
  );

  RelayApi recordingVisits(List<String> visits) => RelayApi(
    Uri.parse('http://relay.test'),
    client: MockClient((request) async {
      if (request.url.pathSegments.last == 'visit') visits.add(request.body);
      return http.Response('{}', 200);
    }),
  );

  testWidgets(
    'a chat moving during the restored finish back lookup is a visit',
    (tester) async {
      final visits = <String>[];
      await restore(tester, history: recordingVisits(visits));
      final back = Completer<void>();
      final controller = platform.controller
        ..holdBack = back.future
        ..delegate.finished(address);
      await tester.pump();
      expect(visits, isEmpty);
      controller
        ..location = moved
        ..delegate.urlChange(const UrlChange(url: moved));
      back.complete();
      await tester.pump();
      expect(visits, [contains(moved)]);
    },
  );

  testWidgets('a restored document finishing after release sends no visit', (
    tester,
  ) async {
    final visits = <String>[];
    final controller = await released(tester, history: recordingVisits(visits));
    controller.delegate.finished(address);
    await tester.pump();
    expect(tab.loadedPage!.context?['state']['url'], address);
    expect(visits, isEmpty);
  });

  testWidgets('cancelling after the old finish restores the chat read', (
    tester,
  ) async {
    final controller = await released(tester);
    final reply = expectLater(showNext(), throwsStateError);
    await tester.pump();
    controller
      ..mark = 'old'
      ..delegate.started(next)
      ..delegate.finished(address);
    await tester.pump();
    expect(tab.loadedPage!.context, isNull);
    tab.loadedPage!.cancel('show');
    await reply;
    await tester.pump();
    expect(tab.loadedPage!.context?['state']['url'], address);
    expect(tab.loadedPage!.browser!.loadProgress.value, isNull);
  });

  testWidgets('the first link after an interactive restore is a visit', (
    tester,
  ) async {
    final visits = <String>[];
    final controller = await released(tester, history: recordingVisits(visits));
    expect(visits, isEmpty);
    controller
      ..location = next
      ..delegate.started(next)
      ..delegate.finished(next);
    await tester.pump();
    expect(visits, [contains(next)]);
  });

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
