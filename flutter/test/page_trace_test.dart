import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:relay_flutter/pages/page_surface.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/shown_page_traces.dart';
import 'package:relay_flutter/pages/web_page.dart';
import 'package:relay_flutter/workspace.dart';
import 'package:webview_flutter_platform_interface/webview_flutter_platform_interface.dart';

import 'support/web_platform.dart';

void main() {
  for (final local in [false, true]) {
    test(
      'showing a new Android ${local ? "local" : "VPN"} tab runs no script before setup',
      () async {
        TestWidgetsFlutterBinding.ensureInitialized();
        final platform = TestWebPlatform();
        WebViewPlatform.instance = platform;
        final api = RelayApi(
          Uri.parse('http://relay.test'),
          client: MockClient((_) async => http.Response('[]', 200)),
        );
        final workspace = Workspace(
          api: api,
          deviceId: 'phone',
          saveConversation: (_) async {},
          // Android records loads and touches without the desktop page trace.
          pages: (spec, changed) => createWebPage(spec, changed, history: api),
        );
        addTearDown(workspace.dispose);
        workspace.apps.add(
          WorkspaceApp.fromJson({'id': 'browser', 'name': 'Browser'}),
        );
        ShownPageTraces(workspace);
        workspace.recorder.keepRecent();

        final opening = workspace.openInNewTab(
          'opener',
          local ? 'http://127.0.0.1:9766/form' : 'https://site.test/',
          vpn: !local,
          local: local,
          show: true,
        );
        final controller = platform.controller;
        expect(workspace.active!.vpn, !local);
        final page = workspace.active!.page!;
        final allowed = page.screenAllowed();
        final browser = page.browser!;
        final cue = browser.showAgent((now: AgentActivity.think, step: null));
        final playing = browser.playing();
        final reload = browser.browserAction('reload');
        final read = browser.read();
        await Future.wait([
          for (final request in [reload, read])
            expectLater(
              request,
              throwsA(predicate((e) => e.toString().contains('Try again'))),
            ),
        ]);
        await cue;
        expect(await playing, isFalse);
        expect(await allowed, isFalse);
        final address = await controller.loaded.future;
        if (local) expect('$address', 'http://relay.localhost:9766/form');
        controller.location = '$address';
        expect(controller.scripts, isEmpty);
        expect(controller.resultScripts, isEmpty);
        controller.delegate.finished(controller.location);
        await opening;
        expect(workspace.error, isNull);
        expect((await browser.read())['url'], controller.location);
        // The server refuses a Browser comment on a local page by this.
        expect((page.context!['state'] as Map)['local'], local ? true : null);
      },
    );
  }

  test(
    'the background traces only a shown page, lightly, and not while the '
    'user describes the bug; a recording traces every page in full',
    () async {
      TestWidgetsFlutterBinding.ensureInitialized();
      final platform = TestWebPlatform();
      WebViewPlatform.instance = platform;
      final api = RelayApi(
        Uri.parse('http://relay.test'),
        client: MockClient((_) async => http.Response('[]', 200)),
      );
      final recorder = api.recorder = BugRecorder();
      addTearDown(recorder.stop);
      final page = createWebPage(
        PageSpec(
          id: 'tab',
          appId: 'browser',
          name: 'Browser',
          sessionId: 'session',
          relayOrigin: api.origin,
        ),
        (_) {},
        records: api,
      );
      addTearDown(page.dispose);
      Future<String> after(void Function() change) async {
        change();
        await pumpEventQueue();
        final last = platform.controller.scripts.last;
        return last.endsWith(')(false)')
            ? 'light'
            : last.endsWith(')(true)')
            ? 'full'
            : last;
      }

      const off = 'window.__relayTrace?.stop()';
      expect(await after(recorder.keepRecent), off);
      expect(await after(() => page.browser!.shown = true), 'light');
      expect(await after(recorder.stopPressed), off);
      expect(await after(recorder.resume), 'light');
      expect(await after(() => page.browser!.shown = false), off);
      expect(await after(recorder.start), 'full');
      expect(await after(recorder.stopPressed), 'full');
      expect(await after(recorder.stop), off);
    },
  );
}
