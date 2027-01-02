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

  test('a local tab opens only localhost: on Windows by the address the link '
      'has, on Mac and Android by relay.localhost', () async {
    for (final platform in [
      TargetPlatform.macOS,
      TargetPlatform.windows,
      TargetPlatform.android,
    ]) {
      debugDefaultTargetPlatformOverride = platform;
      final own = platform == TargetPlatform.windows;
      for (final host in ['localhost', '127.0.0.1', 'relay.localhost']) {
        const rest = ':9766/a%20b?part=2&x=#form';
        final shown = 'http://${own ? host : 'relay.localhost'}$rest';
        final reason = '$platform $host';
        for (final text in ['$host$rest', 'http://$host$rest']) {
          expect(
            '${await browserUrl(text, BrowserRoute.local)}',
            shown,
            reason: reason,
          );
        }
        expect(
          await pageAllowed('http://$host:1/', BrowserRoute.local),
          own || host == 'relay.localhost',
          reason: reason,
        );
        for (final route in [BrowserRoute.device, BrowserRoute.vpn]) {
          if (host == 'relay.localhost') continue;
          expect(
            await pageAllowed('http://$host:1/', route),
            isFalse,
            reason: reason,
          );
        }
      }
      for (final text in [
        'https://example.com/',
        'http://127.0.0.2:9766/',
        'http://user@127.0.0.1:9766/',
        'file:///etc/hosts',
      ]) {
        await expectLater(
          browserUrl(text, BrowserRoute.local),
          throwsException,
          reason: '$platform $text',
        );
        expect(await pageAllowed(text, BrowserRoute.local), isFalse);
      }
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
    // So a local page's link to one opens in a tab of its own, on Windows too.
    for (final platform in [TargetPlatform.macOS, TargetPlatform.windows]) {
      debugDefaultTargetPlatformOverride = platform;
      expect(await pageAllowed('$file', BrowserRoute.local), isFalse);
    }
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
