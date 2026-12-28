import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/pages/rule_set.dart';

// Rules in the service's RuleSet format (server/filter-lists.ts).
RuleSet rules({
  List<Map<String, Object>> block = const [],
  List<Map<String, Object>> allow = const [],
  List<String> allowSites = const [],
}) => RuleSet.fromJson({
  'version': 'v1',
  'block': block,
  'allow': allow,
  'allowSites': allowSites,
  'hide': {
    'generic': ['.ad'],
    'genericExcept': <String, Object>{},
    'sites': <String, Object>{},
    'noGeneric': <String>[],
    'noHiding': <String>[],
  },
});

final news = Uri.parse('https://news.example/today');
bool refused(RuleSet set, String url, [RequestType? type, Uri? page]) =>
    set.refuses(Uri.parse(url), type, page ?? news);

void main() {
  test('host rules match the host and its subdomains only', () {
    final set = rules(
      block: [
        {'pattern': '||ads.example^'},
      ],
    );
    expect(refused(set, 'https://ads.example/a.js'), isTrue);
    expect(refused(set, 'https://cdn.ads.example:8443/x'), isTrue);
    expect(refused(set, 'https://ads.example'), isTrue);
    expect(refused(set, 'https://notads.example/'), isFalse);
    expect(refused(set, 'https://ads.example.org/'), isFalse);
    expect(refused(set, 'https://site.example/?u=ads.example'), isFalse);
  });

  test('address patterns with words, wildcards and separators', () {
    final set = rules(
      block: [
        {'pattern': '/banner/*.gif'},
        {'pattern': '-adframe.'},
        {'pattern': '|https://track.'},
        {'pattern': '/pixel.gif^'},
      ],
    );
    expect(refused(set, 'https://a.example/banner/top.gif'), isTrue);
    expect(refused(set, 'https://a.example/img/banner.gif'), isFalse);
    expect(refused(set, 'https://a.example/x-adframe.html'), isTrue);
    expect(refused(set, 'https://track.example/p'), isTrue);
    expect(refused(set, 'https://a.example/?r=https://track.example'), isFalse);
    expect(refused(set, 'https://a.example/pixel.gif'), isTrue);
    expect(refused(set, 'https://a.example/pixel.gif?x=1'), isTrue);
    expect(refused(set, 'https://a.example/pixel.gifs'), isFalse);
  });

  test('wildcards and anchors match without backtracking', () {
    final set = rules(
      block: [
        {'pattern': '/*/*/*/*/x'},
        {'pattern': '*.gif|'},
        {'pattern': '||cdn.*/ad^'},
      ],
    );
    expect(refused(set, 'https://a.example/a/b/c/d/x'), isTrue);
    expect(refused(set, 'https://a.example/${'a/' * 4000}y'), isFalse);
    expect(refused(set, 'https://a.example/top.gif'), isTrue);
    expect(refused(set, 'https://a.example/top.gif?x'), isFalse);
    expect(refused(set, 'https://img.cdn.example/ad?id=1'), isTrue);
    expect(refused(set, 'https://img.example/?u=cdn.example/ad'), isFalse);
  });

  test('types, party and the page\'s site narrow a rule', () {
    final set = rules(
      block: [
        {
          'pattern': '||cdn.example^',
          'types': ['script'],
          'party': 'third',
        },
        {
          'pattern': '/promo/',
          'sites': ['news.example'],
        },
        {
          'pattern': '/sponsor/',
          'notSites': ['news.example'],
        },
      ],
    );
    expect(
      refused(set, 'https://cdn.example/a.js', RequestType.script),
      isTrue,
    );
    expect(
      refused(set, 'https://cdn.example/a.png', RequestType.image),
      isFalse,
    );
    expect(refused(set, 'https://cdn.example/a.js'), isFalse);
    final own = Uri.parse('https://www.cdn.example/');
    expect(
      refused(set, 'https://cdn.example/a.js', RequestType.script, own),
      isFalse,
    );
    expect(refused(set, 'https://x.example/promo/1'), isTrue);
    expect(
      refused(
        set,
        'https://x.example/promo/1',
        null,
        Uri.parse('https://other.example/'),
      ),
      isFalse,
    );
    expect(refused(set, 'https://x.example/sponsor/1'), isFalse);
  });

  test(
    'a site\'s own subdomains are first party, a registry\'s others third',
    () {
      final set = rules(
        block: [
          {'pattern': '/track.js', 'party': 'third'},
        ],
      );
      final zdf = Uri.parse('https://www.zdf.de/');
      expect(refused(set, 'https://api.zdf.de/track.js', null, zdf), isFalse);
      expect(refused(set, 'https://cdn.other.de/track.js', null, zdf), isTrue);
      final shop = Uri.parse('https://shop.example.co.uk/');
      expect(
        refused(set, 'https://img.example.co.uk/track.js', null, shop),
        isFalse,
      );
      expect(
        refused(set, 'https://ads.other.co.uk/track.js', null, shop),
        isTrue,
      );
    },
  );

  test('exceptions, allowed sites and the page itself are never refused', () {
    final set = rules(
      block: [
        {'pattern': '||ads.example^'},
        {'pattern': '/ad/'},
      ],
      allow: [
        {'pattern': '||ads.example/ok^'},
      ],
      allowSites: ['trusted.example'],
    );
    expect(refused(set, 'https://ads.example/ok/1.js'), isFalse);
    expect(refused(set, 'https://ads.example/other.js'), isTrue);
    final trusted = Uri.parse('https://shop.trusted.example/');
    expect(refused(set, 'https://ads.example/x.js', null, trusted), isFalse);
    final page = Uri.parse('https://news.example/ad/story');
    expect(set.refuses(page, null, page), isFalse);
  });

  test('page rules: document rules for any tab, popup rules for new tabs', () {
    final pages = PageRules.fromJson({
      'version': 'v1',
      'block': [
        {'pattern': '||stake.example/*&clickid='},
      ],
      'popup': [
        {'pattern': '||pwrgamerz.example^'},
        {
          'pattern': '||pops.example^',
          'sites': ['stream.example'],
        },
      ],
      'popupAllow': [
        {'pattern': '||pwrgamerz.example/ok^'},
      ],
      'allowSites': ['trusted.example'],
    });
    final stream = Uri.parse('https://live.stream.example/race');
    bool refusedPage(String url, {bool popup = false, Uri? from}) =>
        pages.refuses(Uri.parse(url), from ?? stream, popup: popup);

    // The tab-under of the report: the page sends its own tab to the ad.
    expect(refusedPage('https://stake.example/?c=x&clickId=1'), isTrue);
    expect(
      refusedPage('https://stake.example/?c=x&clickId=1', popup: true),
      isTrue,
    );
    expect(refusedPage('https://stake.example/'), isFalse);
    // The new tab's hop to a popup-ruled address.
    expect(
      refusedPage('https://to.pwrgamerz.example/cmp/1', popup: true),
      isTrue,
    );
    expect(refusedPage('https://to.pwrgamerz.example/cmp/1'), isFalse);
    expect(refusedPage('https://pwrgamerz.example/ok/1', popup: true), isFalse);
    // Sites name the page that sends the tab there.
    expect(refusedPage('https://pops.example/', popup: true), isTrue);
    expect(
      refusedPage(
        'https://pops.example/',
        popup: true,
        from: Uri.parse('https://news.example/'),
      ),
      isFalse,
    );
    // Sites the lists let off, as the sender or the page.
    expect(
      refusedPage(
        'https://stake.example/?clickId=1',
        from: Uri.parse('https://trusted.example/'),
      ),
      isFalse,
    );
  });
}
