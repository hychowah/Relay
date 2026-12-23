import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:relay_flutter/page_surface.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/web_page.dart';
import 'package:webview_flutter_platform_interface/webview_flutter_platform_interface.dart';

import 'support/web_platform.dart';

void main() {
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
