import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/links.dart';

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

  test('a mail link, and any link on Android, stays outside Relay', () async {
    for (final (platform, url) in [
      (TargetPlatform.macOS, 'mailto:a@example.com'),
      (TargetPlatform.android, 'https://a.example/'),
    ]) {
      debugDefaultTargetPlatformOverride = platform;
      // The test has no url_launcher plugin; only where the link went matters.
      await openLink(Uri.parse(url), 'tab', inRelay).catchError((_) {});
    }
    expect(opened, isEmpty);
  });
}
