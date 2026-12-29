import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/pages/android_page_touches.dart';
import 'package:relay_flutter/pages/browser_route.dart';
import 'package:relay_flutter/pages/page_surface.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/pages/web_page.dart';
import 'package:webview_flutter/webview_flutter.dart' show WebViewController;
import 'package:webview_flutter_android/webview_flutter_android.dart';
import 'package:webview_flutter_platform_interface/webview_flutter_platform_interface.dart';

import 'support/fixture.dart';
import 'support/web_platform.dart';

// Pause initialization before routing, while the tab can already receive touches.
class _PhonePlatform extends TestWebPlatform {
  final setup = Completer<void>();

  @override
  PlatformWebViewController createPlatformWebViewController(
    PlatformWebViewControllerCreationParams params,
  ) => controller = _PhoneController(params, setup.future);
}

class _PhoneController extends TestController
    implements AndroidWebViewController {
  _PhoneController(super.params, this.setup);
  final Future<void> setup;

  @override
  int get webViewIdentifier => 1;
  @override
  Future<void> setJavaScriptMode(JavaScriptMode mode) => setup;
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  final binding = TestWidgetsFlutterBinding.ensureInitialized();

  late _PhonePlatform platform;
  late Fixture f;
  late PageSurface page;

  setUp(() async {
    platform = _PhonePlatform();
    WebViewPlatform.instance = platform;
    f = Fixture();
    addTearDown(f.w.dispose);
    final app = WorkspaceApp.fromJson(apps.first);
    f.w.apps.add(app);
    final tab = await f.w.openApp(app, route: BrowserRoute.vpn);
    tab.dropPage();
    page = createWebPage(f.pages.single.spec, (_) {});
    tab.page = page;
  });

  test(
    'chat sends without page context during and after failed VPN setup',
    () async {
      Future<void> send(String text) async {
        await f.w.send(text);
        expect(f.sent!['text'], text);
        expect(f.sent, isNot(contains('appContext')));
        expect(platform.controller.scripts, isEmpty);
        expect(platform.controller.resultScripts, isEmpty);
      }

      await send('During setup');
      platform.setup.completeError(Exception('Setup failed'));
      await expectLater(page.ready, throwsException);
      await expectLater(
        page.browser!.read(),
        throwsA(
          predicate(
            (e) => e.toString().contains('the tab could not be set up'),
          ),
        ),
      );
      await send('After failure');
    },
  );

  test(
    'a background touch asks the page only once the VPN route is ready',
    () async {
      final recorder = f.w.recorder..keepRecent();
      addTearDown(recorder.stop);
      page.recordTouches(recorder);
      final controller = platform.controller;
      addTearDown(
        () =>
            forgetTouchesOnAndroid(WebViewController.fromPlatform(controller)),
      );
      Future<Json> touch() async {
        await binding.defaultBinaryMessenger.handlePlatformMessage(
          'app.relay/page-touches',
          const StandardMethodCodec().encodeMethodCall(
            const MethodCall('touch', {'view': 1, 'end': 'up'}),
          ),
          null,
        );
        final note = recorder.events.last;
        expect(note['kind'], 'touch');
        expect(note['end'], 'up');
        return note;
      }

      expect(await touch(), isNot(contains('answerMs')));
      expect(controller.resultScripts, isEmpty);
      platform.setup.complete();
      await pumpEventQueue();
      expect((await touch())['answerMs'], isA<int>());
      expect(controller.resultScripts, hasLength(1));
      expect(pageTitleOnAndroid(1), page.title);
    },
  );
}
