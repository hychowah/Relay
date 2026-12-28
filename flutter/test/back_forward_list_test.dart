import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/pages/browser_route.dart';
import 'package:relay_flutter/pages/page_surface.dart';
import 'package:relay_flutter/tab_files.dart';
import 'package:relay_flutter/pages/web_page.dart';
import 'package:relay_flutter/workspace.dart';
import 'package:webview_flutter_platform_interface/webview_flutter_platform_interface.dart';

import 'support/file_holds.dart';
import 'support/fixture.dart';
import 'support/web_platform.dart';

// An address that needs no name lookup.
const _address = 'https://93.184.216.34/b';

void main() {
  final binding = TestWidgetsFlutterBinding.ensureInitialized();

  test(
    'a reopened tab gets the list its last page kept, for the same address '
    'and route only, and none is kept once a page showed a password field',
    () async {
      // The native side: gives [list], and hears the lists given back.
      Uint8List? list = Uint8List.fromList([1, 2]);
      final reopened = <List<int>>[];
      const channel = MethodChannel('app.relay/browser');
      binding.defaultBinaryMessenger.setMockMethodCallHandler(channel, (
        call,
      ) async {
        if (call.method == 'backForwardList') return list;
        if (call.method != 'reopenBackForwardList') return null;
        reopened.add((call.arguments as Map)['list'] as List<int>);
        return true;
      });
      addTearDown(
        () => binding.defaultBinaryMessenger.setMockMethodCallHandler(
          channel,
          null,
        ),
      );
      final f = Fixture(
        session: {
          'active': 0,
          'tabs': [
            {'id': 'tab', 'appId': 'browser', 'url': _address},
          ],
        },
      );
      addTearDown(f.w.dispose);
      final folder = Directory.systemTemp.createTempSync('back-forward');
      addTearDown(() => folder.deleteSync(recursive: true));
      final lists = await TabFiles.open(
        f.w,
        () => f.w.sessionTabIds,
        folder,
        'list',
      );
      final platform = TestWebPlatform();
      WebViewPlatform.instance = platform;

      // The tab's new page loading [address] again, and whether it asked for
      // the address itself rather than for its list.
      Future<bool> reopen(
        String address, {
        BrowserRoute route = BrowserRoute.device,
        bool password = false,
      }) async {
        final page = createWebPage(
          PageSpec(
            id: 'tab',
            appId: 'browser',
            name: 'Browser',
            sessionId: 'session',
            relayOrigin: Uri.parse('http://relay.test'),
            route: route,
            startPage: false,
          ),
          (_) {},
          backForwardLists: lists,
        );
        addTearDown(page.dispose);
        await page.ready;
        final controller = platform.controller
          ..location = address
          ..password = password;
        final loading = page.browser!.navigate(address, restoring: true);
        // Reading the file takes real time.
        await Future<void>.delayed(const Duration(milliseconds: 100));
        final asked = controller.loaded.isCompleted;
        controller.delegate.finished(address);
        await loading;
        return asked;
      }

      final file = File('${folder.path}/tab.list');
      final kept = [...'device $_address\n'.codeUnits, 1, 2];
      expect(await reopen(_address), isTrue, reason: 'Nothing kept yet.');
      await holds(file, kept);
      expect(await reopen(_address), isFalse);
      expect(reopened, [
        [1, 2],
      ]);

      list = null;
      expect(await reopen('https://93.184.216.34/other'), isTrue);
      await holds(file);

      list = Uint8List.fromList([3]);
      await reopen(_address);
      await holds(file, [...'device $_address\n'.codeUnits, 3]);
      expect(await reopen(_address, route: BrowserRoute.vpn), isTrue);
      await holds(file, [...'vpn $_address\n'.codeUnits, 3]);
      await reopen(_address, password: true);
      await holds(file);
      expect(reopened, hasLength(1));
    },
  );
}
