// Windows check of the address rule, as app pages check it before a load and
// Browser pages once a page starts, and of downloads, against a real WebView2
// through lib/pages/windows_web_view.dart. Run it on
// Windows from a copy of flutter/ on the Windows drive with
// `flutter test integration_test/windows_web_view_test.dart -d windows`.
// It uses only a loopback fixture server and a temporary WebView2 data folder:
// no Relay server and none of the app's settings, records or sign-ins.
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/pages/browser_downloads.dart';
import 'package:relay_flutter/pages/windows_web_view.dart';
import 'package:webview_flutter/webview_flutter.dart';

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('a page cannot reach a refused address; Browser pages download', (
    tester,
  ) async {
    expect(Platform.isWindows, isTrue, reason: 'Run on Windows.');
    final data = await Directory.systemTemp.createTemp('relay-webview-test.');
    await registerWindowsWebView(data.path);

    final served = <String>[], requests = <String>[];
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    final download = 'relay-download-test-${server.port}';
    server.listen((request) async {
      final path = request.uri.path, response = request.response;
      final body = await utf8.decodeStream(request);
      served.add(path);
      requests.add(
        '${request.method} ${request.uri} '
        'from ${request.headers.value('referer')} $body',
      );
      if (path == '/redirect' || path == '/redirect-public') {
        await response.redirect(
          Uri.parse(path == '/redirect' ? '/private' : '/public?moved'),
        );
        return;
      }
      if (path == '/download') {
        response.headers.set(
          'content-disposition',
          'attachment; filename=$download.txt',
        );
        response.write('download');
      } else {
        response.headers.contentType = ContentType.html;
        response.write(
          path == '/private'
              ? '''<title>Private</title>PRIVATE PAGE
                 <script>RelayBrowser.postMessage('private')</script>'''
              : path == '/posted'
              ? '<title>Posted</title>POSTED $body'
              : '''<!doctype html><title>Public</title>
                 <a id="link" href="/private">private link</a>
                 <a id="moved" href="/redirect-public">moved link</a>
                 <form id="form" method="post" action="/posted">
                   <input name="field" value="sent"></form>
                 <script>addEventListener('popstate', () => {
                   if (location.search === '?script') location = '/private';
                 });</script>''',
        );
      }
      await response.close();
    });
    final origin = 'http://127.0.0.1:${server.port}';

    // The fixture stands in for the Browser's rule: /private is refused,
    // except for the loads [letThrough] lets pass as an unasked load would.
    var letThrough = 0;
    final asked = <String>[], seen = <String>[];
    var finished = 0;
    final controller = WebViewController();
    await controller.setJavaScriptMode(JavaScriptMode.unrestricted);
    await controller.setNavigationDelegate(
      NavigationDelegate(
        onNavigationRequest: (request) {
          if (request.isMainFrame) asked.add(request.url);
          if (!request.url.contains('/private')) {
            return NavigationDecision.navigate;
          }
          if (letThrough == 0) return NavigationDecision.prevent;
          letThrough--;
          return NavigationDecision.navigate;
        },
        onPageFinished: (url) {
          seen.add(url);
          finished++;
        },
        onUrlChange: (change) => seen.add(change.url ?? ''),
      ),
    );
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(body: WebViewWidget(controller: controller)),
      ),
    );

    Future<void> wait(Duration time) async {
      final end = DateTime.now().add(time);
      while (DateTime.now().isBefore(end)) {
        await Future<void>.delayed(const Duration(milliseconds: 100));
        await tester.pump();
      }
    }

    Future<void> load(String path) async {
      final before = finished;
      await controller.loadRequest(Uri.parse('$origin$path'));
      final end = DateTime.now().add(const Duration(seconds: 15));
      while (finished == before) {
        expect(DateTime.now().isBefore(end), isTrue, reason: 'loads $path');
        await wait(const Duration(milliseconds: 100));
      }
    }

    Future<String> text() async {
      try {
        return '${await controller.runJavaScriptReturningResult('document.body.innerText')}';
      } on StateError {
        return 'blocked';
      }
    }

    // A link and a server redirect are refused. WebView2 sends the request
    // even when its start is cancelled; the page never shows.
    await load('/public');
    await controller.runJavaScript("document.getElementById('link').click()");
    await wait(const Duration(seconds: 2));
    await controller.loadRequest(Uri.parse('$origin/redirect'));
    await wait(const Duration(seconds: 3));
    expect(served, contains('/redirect'));
    expect(asked.where((url) => url.contains('/private')), hasLength(2));
    expect(seen.where((url) => url.contains('/private')), isEmpty);
    expect(await text(), isNot(contains('PRIVATE')));

    // A link that the site redirects to an allowed page reaches it.
    await load('/public');
    await controller.runJavaScript("document.getElementById('moved').click()");
    await wait(const Duration(seconds: 3));
    expect(
      '${await controller.runJavaScriptReturningResult('location.search')}',
      contains('?moved'),
    );

    // After Back over a same-document entry the package lets the next load
    // through without asking; Relay's own check must still refuse it.
    for (final how in ['script', 'link']) {
      await load('/public?$how');
      served.clear();
      asked.clear();
      seen.clear();
      await controller.runJavaScript("history.pushState({}, '', '#moved')");
      await wait(const Duration(seconds: 1));
      await controller.goBack();
      await wait(const Duration(seconds: 1));
      if (how == 'link') {
        await controller.runJavaScript(
          "document.getElementById('link').click()",
        );
      }
      await wait(const Duration(seconds: 3));
      expect(seen.where((url) => url.contains('/private')), isEmpty);
      expect(await text(), isNot(contains('PRIVATE')));
    }

    // A load the package lets through is still checked when it starts, and
    // a refused page is replaced before the app can see or read it.
    await load('/public');
    seen.clear();
    letThrough = 1;
    await controller.runJavaScript("document.getElementById('link').click()");
    await wait(const Duration(seconds: 3));
    expect(seen.where((url) => url.contains('/private')), isEmpty);
    expect(await text(), contains('Relay blocked that address'));

    // A page not given downloads, as app pages are not, saves nothing.
    final downloads = Directory(
      '${Platform.environment['USERPROFILE']}\\Downloads',
    );
    await controller.loadRequest(Uri.parse('$origin/download'));
    await wait(const Duration(seconds: 3));
    expect(served, contains('/download'));
    expect(
      downloads.listSync().where((file) => file.path.contains(download)),
      isEmpty,
    );

    // A Browser page saves each download under a name not yet taken. The
    // real address rule refuses the loopback fixture, so its downloads are
    // named as a page's own (blob:) downloads would be.
    final folder = await Directory.systemTemp.createTemp('relay-downloads.');
    addTearDown(() => folder.delete(recursive: true));
    final owner = BrowserDownloads(
      GlobalKey<ScaffoldMessengerState>(),
      folder: () async => folder,
    );
    final names = <String>[];
    await saveWindowsDownloads(
      controller.platform,
      start: (url, name) => owner.start('blob:fixture', name),
      ended: (path, {required saved}) {
        owner.ended(path, saved: saved);
        if (saved) names.add(path.split(r'\').last);
      },
    );
    for (final name in ['$download.txt', '$download (1).txt']) {
      await controller.loadRequest(Uri.parse('$origin/download'));
      final end = DateTime.now().add(const Duration(seconds: 10));
      while (!names.contains(name) && DateTime.now().isBefore(end)) {
        await wait(const Duration(milliseconds: 200));
      }
      expect(names, contains(name));
    }
    expect(
      File('${folder.path}\\$download.txt').readAsStringSync(),
      'download',
    );

    // A Browser page checks each address once its page starts, so a load is
    // not stopped and started again: a redirect, a form's post and the
    // Referer reach the site as from any browser, each once.
    final browser = WebViewController();
    checkWindowsPagesAfterStart(browser.platform);
    final messages = <String>[], pages = <String>[];
    await browser.setJavaScriptMode(JavaScriptMode.unrestricted);
    await browser.setNavigationDelegate(
      NavigationDelegate(
        onNavigationRequest: (request) => request.url.contains('/private')
            ? NavigationDecision.prevent
            : NavigationDecision.navigate,
        onPageFinished: pages.add,
      ),
    );
    await browser.addJavaScriptChannel(
      'RelayBrowser',
      onMessageReceived: (message) => messages.add(message.message),
    );
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: WebViewWidget(
            key: const ValueKey('browser'),
            controller: browser,
          ),
        ),
      ),
    );
    Future<String> shows() async {
      try {
        return '${await browser.runJavaScriptReturningResult('location.search + document.body.innerText')}';
      } on Object {
        return 'refused or replaced';
      }
    }

    Future<void> fromPublic(String script) async {
      await browser.loadRequest(Uri.parse('$origin/public'));
      await wait(const Duration(seconds: 2));
      requests.clear();
      await browser.runJavaScript(script);
      await wait(const Duration(seconds: 2));
    }

    await fromPublic("document.getElementById('moved').click()");
    expect(await shows(), contains('?moved'));
    expect(requests.where((line) => line.startsWith('GET /redirect-public')), [
      'GET /redirect-public from $origin/public ',
    ]);

    await fromPublic("document.getElementById('form').submit()");
    expect(await shows(), contains('POSTED field=sent'));
    expect(requests.where((line) => line.startsWith('POST /posted')), [
      'POST /posted from $origin/public field=sent',
    ]);

    // A private page, reached by a link or a redirect, may load, but the
    // blocked page replaces it before anything from it reaches the app, and
    // a read made meanwhile is refused.
    for (final script in [
      "document.getElementById('link').click()",
      "location = '/redirect'",
    ]) {
      await browser.loadRequest(Uri.parse('$origin/public'));
      await wait(const Duration(seconds: 2));
      await browser.runJavaScript(script);
      final end = DateTime.now().add(const Duration(seconds: 3));
      while (DateTime.now().isBefore(end)) {
        expect(await shows(), isNot(contains('PRIVATE')));
        await wait(const Duration(milliseconds: 20));
      }
      expect(await shows(), contains('Relay blocked that address'));
      expect(pages.where((url) => url.contains('/private')), isEmpty);
      expect(messages, isNot(contains('private')));
    }

    await tester.pumpWidget(const SizedBox());
    try {
      await data.delete(recursive: true);
    } on FileSystemException {
      // WebView2 may hold its files until the test app exits.
    }
  });
}
