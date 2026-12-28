import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/pages/links.dart';
import 'package:relay_flutter/relay_api.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  tearDown(() => debugDefaultTargetPlatformOverride = null);
  final opened = <(String, String, bool, bool, bool)>[];
  void inRelay(
    String opener,
    String url, {
    required bool vpn,
    required bool local,
    required bool show,
    Uri? openedBy,
  }) => opened.add((opener, url, vpn, local, show));
  setUp(opened.clear);

  test('on the Mac a web link opens a shown Relay tab beside its opener, '
      'where a local address may open a local tab', () async {
    debugDefaultTargetPlatformOverride = TargetPlatform.macOS;
    await openLink(Uri.parse('https://a.example/'), 'tab', inRelay);
    expect(opened, [('tab', 'https://a.example/', false, true, true)]);
  });

  test('on Android a web link opens a Relay tab too, and a mail link stays '
      'outside Relay', () async {
    debugDefaultTargetPlatformOverride = TargetPlatform.android;
    await openLink(Uri.parse('https://a.example/'), 'tab', inRelay);
    expect(opened, [('tab', 'https://a.example/', false, true, true)]);
    opened.clear();
    // The test has no url_launcher plugin; only where the link went matters.
    await openLink(
      Uri.parse('mailto:a@example.com'),
      'tab',
      inRelay,
    ).catchError((_) {});
    expect(opened, isEmpty);
  });

  test('a path in chat opens its shared-file address in a Relay tab', () async {
    debugDefaultTargetPlatformOverride = TargetPlatform.macOS;
    final file = chatLink('/home/you/my%20cv.pdf')!;
    expect('$file', '$relayOrigin/files/home/you/my%20cv.pdf');
    await openLink(file, 'tab', inRelay);
    expect(opened, [('tab', '$file', false, true, true)]);
    expect('${chatLink('https://a.example/')}', 'https://a.example/');
    for (final href in ['//a.example/x', 'notes.md', 'javascript:alert(1)']) {
      expect(chatLink(href), isNull, reason: href);
    }
  });
}
