import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/pages/page_surface.dart';
import 'package:relay_flutter/pages/web_page.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:webview_flutter_platform_interface/webview_flutter_platform_interface.dart';

import 'support/fake_page.dart';
import 'support/fixture.dart';
import 'support/web_platform.dart';

void main() {
  test("an app's answer about going back is not a manual change, and starts "
      'at no each time the app loads', () async {
    final platform = TestWebPlatform();
    WebViewPlatform.instance = platform;
    final changes = <bool>[];
    final page = createWebPage(
      PageSpec(
        id: 'frame',
        appId: 'room-layout',
        name: 'Room layout',
        sessionId: 'session',
        relayOrigin: Uri.parse('http://relay.test'),
        appView: {'url': 'http://app.test/view'},
      ),
      changes.add,
    );
    addTearDown(page.dispose);
    final controller = platform.controller;
    await controller.loaded.future;
    void app(Json message) =>
        controller.emit({'version': 2, 'token': 'frame', ...message});
    app({
      'type': 'relay.ready',
      'context': {'viewId': 'room', 'generation': 0},
    });
    await page.ready;
    expect(page.canGoBack, isFalse);
    changes.clear();

    app({'type': 'relay.canGoBack', 'canGoBack': true});
    expect(page.canGoBack, isTrue);
    expect(changes, [false]);
    expect(page.context!['generation'], 0);
    app({'type': 'relay.canGoBack', 'canGoBack': false, 'token': 'other'});
    expect(page.canGoBack, isTrue);

    await page.goBack();
    expect(
      controller.scripts.last,
      'window.relayPresent({"type":"relay.goBack"})',
    );

    app({
      'type': 'relay.ready',
      'context': {'viewId': 'room', 'generation': 0},
    });
    expect(page.canGoBack, isFalse);
  });

  test('Back reaches an app that is still reopening its saved view', () async {
    final f = Fixture();
    await f.w.start();
    final room = await f.w.openApp(f.w.apps[1]);
    final ready = f.holdPages = Completer();
    final reloaded = f.w.reload();
    await pumpEventQueue();
    final page = room.page! as FakePage;
    final view = page.pending = Completer();
    ready.complete();
    await pumpEventQueue();
    expect(page.lastCommand!['intent']['state'], {'zone': 'work'});

    page.canGoBack = true;
    await f.w.browserAction('back').timeout(const Duration(seconds: 1));
    expect(page.actions, ['back']);
    expect(f.w.error, isNull);
    // The step ends the app's presentation, and the page stays the tab's.
    view.complete({'status': 'stale', 'context': page.context});
    await reloaded;
    expect(room.loadedPage, same(page));
  });
}
