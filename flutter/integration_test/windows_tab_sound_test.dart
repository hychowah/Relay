// Windows check that WebView2 tells Relay a page plays sound, on screen and
// hidden, from a player the page's own audio and video elements do not show.
// Run it on Windows from a copy of flutter/ on the Windows drive with
// `flutter test integration_test/windows_tab_sound_test.dart -d windows`.
// It uses only a loopback fixture server and a temporary WebView2 data folder,
// and its tone is about 60 dB below full scale.
import 'dart:io';

import 'package:flutter/gestures.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/pages/windows_web_view.dart';
import 'package:webview_flutter/webview_flutter.dart';

// A click starts a looping tone in a player kept outside the document, as
// some music sites do.
const _player = '''<!doctype html>
<body style="margin:0"><div style="position:fixed;inset:0" onclick="play()">
Play</div><script>
function play() {
  const rate = 8000, wav = new DataView(new ArrayBuffer(44 + 2 * rate));
  const text = (at, s) => [...s].forEach((c, i) => wav.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF'); wav.setUint32(4, 36 + 2 * rate, true); text(8, 'WAVEfmt ');
  wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
  wav.setUint32(24, rate, true); wav.setUint32(28, 2 * rate, true);
  wav.setUint16(32, 2, true); wav.setUint16(34, 16, true);
  text(36, 'data'); wav.setUint32(40, 2 * rate, true);
  for (let i = 0; i < rate; i++) {
    wav.setInt16(44 + 2 * i, Math.round(40 * Math.sin(2 * Math.PI * 440 * i / rate)), true);
  }
  window.player = new Audio(URL.createObjectURL(new Blob([wav], {type: 'audio/wav'})));
  player.loop = true;
  player.play();
}
</script>''';

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('a page playing sound counts as playing, also when hidden', (
    tester,
  ) async {
    expect(Platform.isWindows, isTrue, reason: 'Run on Windows.');
    final data = await Directory.systemTemp.createTemp('relay-webview-test.');
    await registerWindowsWebView(data.path);

    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    server.listen((request) async {
      request.response.headers.contentType = ContentType.html;
      request.response.write(_player);
      await request.response.close();
    });

    var loaded = false;
    final controller = WebViewController();
    await controller.setJavaScriptMode(JavaScriptMode.unrestricted);
    await controller.setNavigationDelegate(
      NavigationDelegate(onPageFinished: (_) => loaded = true),
    );
    // Hidden as PageStack hides a tab off screen.
    Future<void> show({bool hidden = false}) => tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Offstage(
            offstage: hidden,
            child: WebViewWidget(controller: controller),
          ),
        ),
      ),
    );
    await show();
    await controller.loadRequest(Uri.parse('http://127.0.0.1:${server.port}/'));

    Future<void> until(Future<bool> Function() done, String reason) async {
      final end = DateTime.now().add(const Duration(seconds: 15));
      while (!await done()) {
        expect(DateTime.now().isBefore(end), isTrue, reason: reason);
        await Future<void>.delayed(const Duration(milliseconds: 100));
        await tester.pump();
      }
    }

    Future<bool?> playing() => windowsPlayingAudio(controller.platform);
    Future<String> ask(String script) async =>
        '${await controller.runJavaScriptReturningResult(script)}';

    await until(() async => loaded, 'the page did not load');
    expect(await playing(), isFalse, reason: 'A silent page plays nothing.');

    await tester.tap(find.byType(WebViewWidget), kind: PointerDeviceKind.mouse);
    await until(
      () async => await ask('window.player?.currentTime > 0 ? 1 : 0') == '1',
      'the player did not start',
    );
    await until(
      () async => await playing() ?? false,
      'WebView2 must hear the player',
    );
    expect(
      await ask("document.querySelectorAll('video,audio').length"),
      '0',
      reason: "The page's own elements show nothing.",
    );

    await show(hidden: true);
    final hiddenAt = DateTime.now();
    while (DateTime.now().difference(hiddenAt) < const Duration(seconds: 5)) {
      await Future<void>.delayed(const Duration(milliseconds: 200));
      await tester.pump();
    }
    expect(await playing(), isTrue, reason: 'A hidden page still plays.');

    await controller.runJavaScript('player.pause()');
    await until(
      () async => await playing() == false,
      'a paused player must count as silent',
    );

    await tester.pumpWidget(const SizedBox());
    try {
      await data.delete(recursive: true);
    } on FileSystemException {
      // WebView2 may hold its files until the test app exits.
    }
  });
}
