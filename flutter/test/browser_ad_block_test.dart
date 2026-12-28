import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/pages/browser_ad_block.dart';
import 'package:relay_flutter/pages/page_surface.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _Blocking implements PageBlocking {
  _Blocking(this.site, {this.blocked = 0});
  @override
  final String? site;
  @override
  bool on = true;
  @override
  int blocked;
  @override
  List<String> get blockedLoads => const [];
  int toggles = 0;
  @override
  Future<void> toggle() async {
    toggles++;
    on = !on;
  }

  @override
  Future<bool> navigating(String url) async => true;
  @override
  void openedBy(Uri opener, void Function() close) {}
  @override
  void openedTab() {}
  @override
  void started(String url) {}
  @override
  void dispose() {}
}

void main() {
  test(
    'blocking stays off for the sites saved off, and their subdomains',
    () async {
      SharedPreferences.setMockInitialValues({
        'adBlockOffSites': ['news.example'],
      });
      final adBlock = BrowserAdBlock(
        RelayApi(Uri.parse('http://127.0.0.1:1')),
        await SharedPreferences.getInstance(),
      );
      expect(adBlock.onFor('https://news.example/today'), isFalse);
      expect(adBlock.onFor('https://www.news.example/'), isFalse);
      expect(adBlock.onFor('https://othernews.example/'), isTrue);
      expect(adBlock.onFor('https://shop.example/'), isTrue);
    },
  );

  test('the page rules are kept on this device for the next start', () async {
    SharedPreferences.setMockInitialValues({});
    final folder = await Directory.systemTemp.createTemp('relay-ad-block.');
    addTearDown(() => folder.delete(recursive: true));
    final asked = <String?>[];
    Future<void> started() async {
      final client = MockClient((request) async {
        asked.add(request.headers['If-None-Match']);
        if (request.headers.containsKey('If-None-Match')) {
          return http.Response('', 304);
        }
        return http.Response(
          jsonEncode({
            'version': 'v1',
            'block': [],
            'popup': [],
            'popupAllow': [],
            'allowSites': [],
          }),
          200,
          headers: {'etag': '"v1"'},
        );
      });
      BrowserAdBlock(
        RelayApi(Uri.parse('http://relay.invalid'), client: client),
        await SharedPreferences.getInstance(),
        folder: () async => folder,
      ).start();
    }

    Future<void> until(bool Function() done) async {
      final end = DateTime.now().add(const Duration(seconds: 10));
      while (!done() && DateTime.now().isBefore(end)) {
        await Future<void>.delayed(const Duration(milliseconds: 20));
      }
    }

    final saved = File('${folder.path}/ad-block-pages.json');
    await started();
    await until(saved.existsSync);
    asked.clear();
    await started();
    await until(() => asked.isNotEmpty);
    // The saved copy's version, so the service has nothing new to send.
    expect(asked, ['"v1"']);
  });

  testWidgets(
    'the shield shows the count and turns blocking off for the site',
    (tester) async {
      final blocking = _Blocking('news.example', blocked: 12);
      Widget shield() =>
          MaterialApp(home: Scaffold(body: AdBlockShield(blocking)));
      await tester.pumpWidget(shield());
      expect(find.text('12'), findsOneWidget);
      expect(find.byIcon(Icons.shield), findsOneWidget);
      expect(
        find.byTooltip(
          'Ad blocking on for news.example: 12 blocked. Press to turn off.',
        ),
        findsOneWidget,
      );

      await tester.tap(find.byType(IconButton));
      await tester.pumpWidget(shield());
      expect(blocking.toggles, 1);
      expect(find.byIcon(Icons.shield_outlined), findsOneWidget);
      expect(find.text('12'), findsNothing);
      expect(
        find.byTooltip('Ad blocking off for news.example. Press to turn on.'),
        findsOneWidget,
      );
    },
  );
}
