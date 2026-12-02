import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/browser_ad_block.dart';
import 'package:relay_flutter/page_surface.dart';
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
  Future<void> navigating(String url) async {}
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
