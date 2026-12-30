import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/pages/browser_route.dart';
import 'package:relay_flutter/relay_api.dart';

void main() {
  tearDown(() => debugDefaultTargetPlatformOverride = null);

  test('a typed local address is an http page, not a search', () {
    expect(
      browserAddress('localhost:9766').toString(),
      'http://localhost:9766',
    );
    expect(
      browserAddress('127.0.0.1:9766/a').toString(),
      'http://127.0.0.1:9766/a',
    );
    expect(browserAddress('example.com').scheme, 'https');
    expect(browserAddress('local host').host, 'www.google.com');
  });

  test('text that does not parse as an address is a search', () {
    for (final text in [
      'http://[',
      'github.com:owner/repo',
      'https://notes.md: fix bug',
    ]) {
      expect(namedAddress(text), isNull, reason: text);
      expect(browserAddress(text).queryParameters['q'], text);
    }
  });

  test('only the user opens a local tab on Mac, Windows and Android', () {
    final url = Uri.parse('http://localhost:9766/');
    for (final platform in [
      TargetPlatform.macOS,
      TargetPlatform.windows,
      TargetPlatform.android,
    ]) {
      debugDefaultTargetPlatformOverride = platform;
      expect(BrowserRoute.of(url, vpn: false, local: true), BrowserRoute.local);
      expect(BrowserRoute.of(url, vpn: true, local: false), BrowserRoute.vpn);
      expect(
        BrowserRoute.of(url, vpn: false, local: false),
        BrowserRoute.device,
      );
      expect(
        BrowserRoute.of(
          Uri.parse('https://a.example/'),
          vpn: false,
          local: true,
        ),
        BrowserRoute.device,
      );
    }
  });

  test('a local tab opens only localhost, by relay.localhost', () async {
    for (final text in ['localhost:9766/a', 'http://127.0.0.1:9766/a']) {
      expect(
        '${await browserUrl(text, BrowserRoute.local)}',
        'http://relay.localhost:9766/a',
      );
    }
    for (final text in ['https://example.com/', 'http://127.0.0.2:9766/']) {
      await expectLater(browserUrl(text, BrowserRoute.local), throwsException);
    }
    // A page reaches the Mac's own localhost by the plain names.
    expect(
      await pageAllowed('http://relay.localhost:1/', BrowserRoute.local),
      isTrue,
    );
    expect(
      await pageAllowed('http://localhost:1/', BrowserRoute.local),
      isFalse,
    );
    for (final route in [BrowserRoute.device, BrowserRoute.vpn]) {
      expect(await pageAllowed('http://localhost:1/', route), isFalse);
      expect(await pageAllowed('http://127.0.0.1:1/', route), isFalse);
    }
  });

  test('a shared file opens from Relay in a device tab, and nothing else '
      'of Relay does', () async {
    // The tests' Relay is on the loopback, which is otherwise a local page.
    final file = sharedFileAddress('/home/you/my cv.pdf');
    expect('$file', '$relayOrigin/files/home/you/my%20cv.pdf');
    debugDefaultTargetPlatformOverride = TargetPlatform.macOS;
    for (final (vpn, local) in [(false, true), (true, false)]) {
      expect(
        BrowserRoute.of(file, vpn: vpn, local: local),
        BrowserRoute.device,
      );
    }
    expect(await browserUrl('$file', BrowserRoute.device), file);
    await expectLater(browserUrl('$file', BrowserRoute.vpn), throwsException);
    await expectLater(
      browserUrl(
        '${relayOrigin.resolve('/api/settings/folders')}',
        BrowserRoute.device,
      ),
      throwsException,
    );
  });
}
