// Mac and Windows check of the Browser's ad blocker against real web views:
// WebKit's content rule lists on the Mac, Relay's request filter and hiding
// script over WebView2 on Windows. On the Mac run it from WSL with
// `npm run test:mac -- browser_ad_block_test.dart`; on Windows run it from a
// copy of flutter/ on the Windows drive with
// `flutter test integration_test/browser_ad_block_test.dart -d windows`.
// It uses a loopback fixture and synthetic rules from a fake service: no
// Relay server, filter lists, or the app's settings and sign-ins.
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:relay_flutter/pages/browser_ad_block.dart';
import 'package:relay_flutter/pages/page_surface.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/pages/windows_web_view.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_wkwebview/webview_flutter_wkwebview.dart';

const installedBundleId = 'app.relay.flutterExperiment';

// The same rules in the service's two forms (server/webkit-rules.ts and
// server/filter-lists.ts): images under /ads/ are blocked, .ad-box hidden;
// and page rules (`PageRules`): no tab loads /tab-under, no new tab /popup-ad.
final webkit = {
  'version': 'abc123',
  'lists': [
    jsonEncode([
      {
        'trigger': {
          'url-filter': '/ads/',
          'resource-type': ['image'],
        },
        'action': {'type': 'block'},
      },
      {
        'trigger': {
          'url-filter': '.*',
          'resource-type': ['document'],
          'load-context': ['top-frame'],
        },
        'action': {'type': 'ignore-previous-rules'},
      },
    ]),
    jsonEncode([
      {
        'trigger': {'url-filter': '.*'},
        'action': {'type': 'css-display-none', 'selector': '.ad-box'},
      },
    ]),
  ],
};
final rules = {
  'version': 'abc123',
  'block': [
    {
      'pattern': '/ads/',
      'types': ['image'],
    },
  ],
  'allow': [],
  'allowSites': [],
  'hide': {
    'generic': ['.ad-box'],
    'genericExcept': {},
    'sites': {},
    'noGeneric': [],
    'noHiding': [],
  },
};

final pages = {
  'version': 'abc123',
  'block': [
    {'pattern': '/tab-under'},
  ],
  'popup': [
    {'pattern': '/popup-ad'},
  ],
  'popupAllow': [],
  'allowSites': [],
};

// A 1×1 transparent PNG.
final pixel = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
);

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets(
    'blocks and hides what the rules name, counts it, and stops for a site turned off',
    (tester) async {
      expect(Platform.isMacOS || Platform.isWindows, isTrue);
      if (Platform.isMacOS) {
        expect(
          (await PackageInfo.fromPlatform()).packageName,
          isNot(installedBundleId),
          reason: "Run through npm run test:mac so the installed app's data stays untouched.",
        );
      } else {
        final data = await Directory.systemTemp.createTemp(
          'relay-webview-test.',
        );
        await registerWindowsWebView(data.path);
      }

      final served = <String>[];
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() => server.close(force: true));
      server.listen((request) async {
        final path = request.uri.path, response = request.response;
        served.add(path);
        if (path.endsWith('nchen.html')) {
          // An address the Dart bridge cannot decode (not UTF-8).
          response.headers.contentType = ContentType.html;
          response.write('<title>M</title><img src="/img/m%FCnchen.png">');
        } else if (path == '/hop') {
          // An ad's own page, which sends its new tab on to the ad.
          response.headers.contentType = ContentType.html;
          response.write(
            "<title>Redirecting</title><script>location = '/popup-ad'</script>",
          );
        } else if (path == '/page') {
          response.headers.contentType = ContentType.html;
          response.write(
            '''<!doctype html><title>Ads</title>
          <div class="ad-box">ad</div><div id="story">story</div>
          <img src="/ads/banner.png?visitor=1">
          <iframe src="/tab-under-frame"></iframe>
          ${[for (var i = 0; i < 200; i++) '<img src="/img/$i.png">'].join()}''',
          );
        } else {
          response.headers.contentType = ContentType('image', 'png');
          response.add(pixel);
        }
        await response.close();
      });
      final page = 'http://127.0.0.1:${server.port}/page';

      final api = RelayApi(
        Uri.parse('http://relay.invalid'),
        client: MockClient(
          (request) async => http.Response(
            jsonEncode(switch (request.url.pathSegments.last) {
              'webkit' => webkit,
              'pages' => pages,
              _ => rules,
            }),
            200,
          ),
        ),
      );
      SharedPreferences.setMockInitialValues({});
      final cache = await Directory.systemTemp.createTemp('relay-ad-block.');
      addTearDown(() => cache.delete(recursive: true));
      final adBlock = BrowserAdBlock(
        api,
        await SharedPreferences.getInstance(),
        folder: () async => cache,
      )..start();

      // Set up as web_page.dart sets up a Browser tab.
      var finished = 0, refusals = 0;
      var shown = '';
      final failures = <String>[];
      final views = <WebViewController, PageBlocking>{};
      Future<WebViewController> view() async {
        final controller = WebViewController();
        await controller.setJavaScriptMode(JavaScriptMode.unrestricted);
        if (Platform.isWindows) {
          checkWindowsPagesAfterStart(controller.platform);
        }
        await controller.setNavigationDelegate(
          NavigationDelegate(
            onNavigationRequest: (request) async =>
                !request.isMainFrame ||
                    await views[controller]!.navigating(request.url)
                ? NavigationDecision.navigate
                : NavigationDecision.prevent,
            onPageStarted: (url) => shown = url,
            onPageFinished: (_) => finished++,
            onWebResourceError: (error) {
              if (error.isForMainFrame == true) failures.add(error.description);
            },
          ),
        );
        return controller;
      }

      // The tab, and a second one for a page-opened tab.
      final controller = await view(), popup = await view();
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Row(
              children: [
                Expanded(child: WebViewWidget(controller: controller)),
                Expanded(child: WebViewWidget(controller: popup)),
              ],
            ),
          ),
        ),
      );
      for (final each in [controller, popup]) {
        views[each] = (await adBlock.attach(
          each,
          () {},
          refused: () => refusals++,
        ))!;
      }
      final blocking = views[controller]!;

      Future<void> wait(Duration time) async {
        final end = DateTime.now().add(time);
        while (DateTime.now().isBefore(end)) {
          await Future<void>.delayed(const Duration(milliseconds: 100));
          await tester.pump();
        }
      }

      // Loads the page as a Browser tab does, and waits for its images.
      Future<void> load({bool reload = false}) async {
        served.clear();
        final before = finished;
        if (reload) {
          await blocking.toggle();
        } else {
          await controller.loadRequest(Uri.parse(page));
        }
        final end = DateTime.now().add(const Duration(seconds: 20));
        while (finished == before ||
            served.where((path) => path.startsWith('/img/')).length < 200) {
          if (DateTime.now().isAfter(end)) break;
          await wait(const Duration(milliseconds: 100));
        }
        await wait(const Duration(seconds: 1));
      }

      // A Mac Browser tab hears of each new document from this script.
      if (Platform.isMacOS) {
        await controller.addJavaScriptChannel(
          'RelayBrowser',
          onMessageReceived: (message) {
            if (message.message == 'document') blocking.started(shown);
          },
        );
        await const MethodChannel('app.relay/browser')
            .invokeMethod<void>('documentStartScript', {
              'view': (controller.platform as WebKitWebViewController)
                  .webViewIdentifier,
              'source': "if (window === top) window.webkit.messageHandlers.RelayBrowser.postMessage('document');",
            });
      }

      Future<String> display(String selector) async =>
          '${await controller.runJavaScriptReturningResult("getComputedStyle(document.querySelector('$selector')).display")}'
              .replaceAll('"', '');

      // The rules arrive, and on the Mac compile, after start; the first load
      // on Windows also registers the hiding script, which the next load runs.
      await wait(const Duration(seconds: 3));
      await load();
      await load();
      expect(served.where((path) => path.startsWith('/img/')), hasLength(200));
      expect(served, isNot(contains('/ads/banner.png')));
      // A frame is not a page load: page rules leave it alone.
      expect(served, contains('/tab-under-frame'));
      expect(refusals, 0);
      expect(blocking.blocked, greaterThanOrEqualTo(1));
      expect(blocking.blockedLoads, contains(endsWith('/ads/banner.png')));
      expect(blocking.blockedLoads, everyElement(isNot(contains('visitor'))));
      expect(await display('.ad-box'), 'none');
      expect(await display('#story'), 'block');
      expect(blocking.site, '127.0.0.1');
      expect(blocking.on, isTrue);

      // A page that sends its own tab to an ad stays where it is, without
      // a failure, and the refusal counts.
      served.clear();
      final blocked = blocking.blocked;
      await controller.runJavaScript("location = '/tab-under'");
      await wait(const Duration(seconds: 2));
      expect(served, isNot(contains('/tab-under')));
      expect(await controller.currentUrl(), page);
      expect(refusals, 1);
      expect(failures, isEmpty);
      expect(blocking.blocked, blocked + 1);
      expect(blocking.blockedLoads, contains(endsWith('/tab-under')));

      // Just after its page opens a tab in front, a tab may load its own site
      // but not another (a tab-under), though no rule names it; a moment
      // later it may.
      served.clear();
      blocking.openedTab();
      await controller.runJavaScript("location = '/same-site'");
      await wait(const Duration(seconds: 1));
      expect(served, contains('/same-site'));
      final elsewhere = 'http://localhost:${server.port}/other-site';
      blocking.openedTab();
      await controller.runJavaScript("location = '$elsewhere'");
      await wait(const Duration(seconds: 1));
      expect(served, isNot(contains('/other-site')));
      expect(await controller.currentUrl(), endsWith('/same-site'));
      expect(refusals, 2);
      expect(failures, isEmpty);
      await wait(const Duration(seconds: 3));
      await controller.runJavaScript("location = '$elsewhere'");
      await wait(const Duration(seconds: 1));
      expect(served, contains('/other-site'));

      // A tab the page opened closes when its ad's page sends it on to an
      // address a popup rule names.
      var closed = 0;
      views[popup]!.openedBy(Uri.parse(page), () => closed++);
      await popup.loadRequest(Uri.parse('http://127.0.0.1:${server.port}/hop'));
      final closing = DateTime.now().add(const Duration(seconds: 10));
      while (closed == 0 && DateTime.now().isBefore(closing)) {
        await wait(const Duration(milliseconds: 100));
      }
      expect(closed, 1);
      expect(served, contains('/hop'));
      expect(served, isNot(contains('/popup-ad')));
      expect(refusals, 2);

      // In its first seconds, a page-opened tab that is sent elsewhere as
      // its page opens a tab keeps that page, and stays open.
      served.clear();
      views[popup]!.openedTab();
      await popup.runJavaScript("location = '$elsewhere'");
      await wait(const Duration(seconds: 1));
      expect(served, isNot(contains('/other-site')));
      expect(closed, 1);
      expect(refusals, 3);

      // A page and an image at addresses that are not UTF-8 still load.
      served.clear();
      final before = finished;
      await controller.loadRequest(
        Uri.parse('http://127.0.0.1:${server.port}/m%FCnchen.html'),
      );
      final end = DateTime.now().add(const Duration(seconds: 15));
      while (finished == before && DateTime.now().isBefore(end)) {
        await wait(const Duration(milliseconds: 100));
      }
      await wait(const Duration(seconds: 1));
      expect(served.where((path) => path.endsWith('nchen.html')), hasLength(1));
      expect(served.where((path) => path.endsWith('nchen.png')), hasLength(1));

      // Off for the site: everything loads and shows.
      await load();
      await load(reload: true);
      expect(blocking.on, isFalse);
      expect(served, contains('/ads/banner.png'));
      expect(blocking.blocked, 0);
      expect(await display('.ad-box'), 'block');
      expect(adBlock.onFor(page), isFalse);
    },
  );
}
