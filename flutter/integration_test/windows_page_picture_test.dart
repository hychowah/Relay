// Windows check that WebView2 gives a tab's picture: a JPEG of the visible
// part of the page, at most 1000 pixels wide, on screen, hidden, and hidden
// just after it was asked for. Run it on Windows from a copy of flutter/ on
// the Windows drive with
// `flutter test integration_test/windows_page_picture_test.dart -d windows`.
// It uses only a loopback fixture server and a temporary WebView2 data folder.
import 'dart:io';
import 'dart:math';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/pages/windows_web_view.dart';
import 'package:webview_flutter/webview_flutter.dart';

// Red, green and blue bands, each taller than the window, without a
// scrollbar, so the page's width is the web view's.
const _bands = '''<!doctype html>
<style>html{scrollbar-width:none}body{margin:0}div{height:3000px}</style>
<div style="background:#f00"></div><div style="background:#0f0"></div>
<div style="background:#00f"></div>''';

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('a page gives a picture of its visible part, also when hidden', (
    tester,
  ) async {
    expect(Platform.isWindows, isTrue, reason: 'Run on Windows.');
    final data = await Directory.systemTemp.createTemp('relay-webview-test.');
    await registerWindowsWebView(data.path);

    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    server.listen((request) async {
      request.response.headers.contentType = ContentType.html;
      request.response.write(_bands);
      await request.response.close();
    });

    var loaded = false;
    final controller = WebViewController();
    await controller.setJavaScriptMode(JavaScriptMode.unrestricted);
    await controller.setNavigationDelegate(
      NavigationDelegate(onPageFinished: (_) => loaded = true),
    );
    final boundary = GlobalKey();
    // Hidden as PageStack hides a tab off screen.
    Future<void> show({bool hidden = false}) => tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Offstage(
            offstage: hidden,
            child: RepaintBoundary(
              key: boundary,
              child: WebViewWidget(controller: controller),
            ),
          ),
        ),
      ),
    );
    Future<void> wait(Duration time) async {
      final end = DateTime.now().add(time);
      while (DateTime.now().isBefore(end)) {
        await Future<void>.delayed(const Duration(milliseconds: 100));
        await tester.pump();
      }
    }

    await show();
    await controller.loadRequest(Uri.parse('http://127.0.0.1:${server.port}/'));
    final end = DateTime.now().add(const Duration(seconds: 15));
    while (!loaded) {
      expect(DateTime.now().isBefore(end), isTrue, reason: 'Not loaded.');
      await wait(const Duration(milliseconds: 100));
    }
    // The green band fills the window.
    await controller.runJavaScript('scrollTo(0, 3200)');
    await wait(const Duration(milliseconds: 500));

    Future<void> green(ui.Image image, String when) async {
      final pixels = (await image.toByteData())!;
      final at = 4 * (image.height ~/ 2 * image.width + image.width ~/ 2);
      final [r, g, b] = [for (var i = 0; i < 3; i++) pixels.getUint8(at + i)];
      expect(
        g > 180 && r < 80 && b < 80,
        isTrue,
        reason: 'Expected green $when, got ($r, $g, $b).',
      );
    }

    // Within TabPictures' two seconds; prints its size and time.
    Future<void> take(String when, {int width = 1000}) async {
      final watch = Stopwatch()..start();
      final jpeg = await windowsPageJpeg(
        controller.platform,
        width: width,
        quality: 60,
      ).timeout(const Duration(seconds: 2));
      expect(jpeg, isNotNull, reason: 'No picture $when.');
      // ignore: avoid_print
      print(
        'Picture $when: ${jpeg!.length} bytes, '
        '${watch.elapsedMilliseconds} ms.',
      );
      expect(jpeg.sublist(0, 2), [0xFF, 0xD8], reason: 'A JPEG $when.');
      final codec = await ui.instantiateImageCodec(jpeg);
      final image = (await codec.getNextFrame()).image;
      codec.dispose();
      expect(
        image.width,
        closeTo(min(width, tester.view.physicalSize.width), 2),
      );
      await green(image, when);
      image.dispose();
    }

    // A scaled capture used to turn the live texture white outside the
    // smaller picture for a frame. The returned JPEG was correct throughout.
    final live =
        boundary.currentContext!.findRenderObject()! as RenderRepaintBoundary;
    await controller.runJavaScript(
      'window.scrolling=setInterval(()=>scrollBy(0,1),30)',
    );
    for (var i = 0; i < 4; i++) {
      final taking = take('while scrolling', width: 400);
      for (var j = 0; j < 12; j++) {
        final frame = await live.toImage(pixelRatio: 0.05);
        await green(frame, 'in the live view during capture');
        frame.dispose();
        await Future<void>.delayed(const Duration(milliseconds: 8));
      }
      await taking;
    }
    await controller.runJavaScript('clearInterval(window.scrolling)');
    await take('on screen');

    final asked = Future.wait([
      take('hidden just after it was asked for'),
      take('overlapping the first capture', width: 400),
    ]);
    await show(hidden: true);
    await asked;

    await wait(const Duration(seconds: 2));
    await take('hidden');

    await tester.pumpWidget(const SizedBox());
    try {
      await data.delete(recursive: true);
    } on FileSystemException {
      // WebView2 may hold its files until the test app exits.
    }
  });
}
