import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:relay_flutter/pages/browser_route.dart';
import 'package:relay_flutter/relay_records.dart';
import 'package:relay_flutter/tab_picks.dart';
import 'package:relay_flutter/tab_search.dart';
import 'package:relay_flutter/workspace.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/browser_tab.dart';
import 'support/fake_page.dart';
import 'support/tab_search_relay.dart';

Future<void> _settle() =>
    Future<void>.delayed(const Duration(milliseconds: 20));

void main() {
  test(
    'words match titles, addresses and page text at once, app tabs by title',
    () {
      final search = TabSearch(TabSearchRelay().api)..show();
      final curry = browserTab('curry', 'Chicken curry', 'https://food.test/a');
      final rice = browserTab('rice', 'Dinner', 'https://food.test/b');
      final code = browserTab('code', 'relay', 'https://github.com/x/relay');
      search.follow([
        curry,
        rice,
        code,
        WorkspaceTab(appId: 'research', name: 'Desk report'),
        WorkspaceTab(),
      ]);
      readTabPage(search, curry, 'Simmer with carrots');
      readTabPage(search, rice, 'Rice and chicken curry');

      search.type('curry');
      expect(resultTitles(search), ['Chicken curry', 'Dinner']);
      search.type('chicken carrots');
      expect(resultTitles(search), ['Chicken curry']);
      search.type('github');
      expect(resultTitles(search), ['relay']);
      search.type('ghub');
      expect(resultTitles(search), ['relay']);
      search.type('desk');
      expect(resultTitles(search), ['Desk report']);
      search.type('new tab');
      expect(search.results, isEmpty);
      search.dispose();
    },
  );

  test('the toolbar also offers apps no tab shows, by name, once typed', () {
    final search = TabSearch(TabSearchRelay().api);
    WorkspaceApp app(String id, String name, {bool view = true}) =>
        WorkspaceApp.fromJson({'id': id, 'name': name, 'hasView': view});
    final apps = [
      app('notes', 'Research notes'),
      app('research', 'Research'),
      app('files', 'Research files', view: false),
      app('room', 'Room layout'),
    ];
    search.follow([WorkspaceTab(appId: 'room', name: 'Room layout')], apps);
    search.show();
    expect(search.apps, isEmpty);
    search.type('resaerch');
    expect(
      [for (final app in search.apps) app.name],
      ['Research notes', 'Research'],
    );
    // The exact name first.
    search.type('research');
    expect(search.apps.first.name, 'Research');
    search.type('room');
    expect(search.apps, isEmpty);
    search.show(InPane(WorkspaceTab(), const []));
    search.type('research');
    expect(search.apps, isEmpty);
    search.dispose();
  });

  test("a split pane's search lists every tab it can show until the user "
      'types, never those the split shows, and the toolbar takes it over', () {
    final search = TabSearch(TabSearchRelay().api);
    final chicken = browserTab('a', 'Chicken curry', 'https://food.test/a');
    final thai = browserTab('b', 'Thai curry', 'https://food.test/b');
    final rice = browserTab('c', 'Rice curry', 'https://food.test/c');
    search.follow([chicken, thai, rice, WorkspaceTab()]);

    search.show(InPane(thai, [thai]));
    expect(search.pane, thai);
    expect(resultTitles(search), ['Chicken curry', 'Rice curry']);
    search.type('curry');
    expect(resultTitles(search), ['Chicken curry', 'Rice curry']);
    search.type('rice');
    expect(resultTitles(search), ['Rice curry']);

    search.show();
    expect((search.pane, search.query), (null, ''));
    expect(search.results, isEmpty);
    search.type('thai');
    expect(resultTitles(search), ['Thai curry']);
    search.dispose();
  });

  test('only http pages outside VPN tabs without a password field are shared, once each', () async {
    final relay = TabSearchRelay();
    final search = TabSearch(relay.api)..show();
    final open = browserTab('open', 'Notes', 'https://notes.test/');
    final vpn = browserTab('vpn', 'Bank', 'https://bank.test/', vpn: true);
    final login = browserTab('login', 'Sign in', 'https://mail.test/');
    final file = browserTab('file', 'Local', 'file:///report.html');
    search.follow([open, vpn, login, file]);
    readTabPage(search, open, 'Groceries');
    readTabPage(search, open, 'Groceries');
    readTabPage(search, vpn, 'Balance');
    readTabPage(search, login, 'Password', more: {'password': true});
    readTabPage(search, file, 'Draft');
    readTabPage(search, open, 'Groceries and milk');
    await _settle();
    expect(relay.shared, ['open Groceries', 'open Groceries and milk']);

    search.type('balance');
    expect(resultTitles(search), ['Bank']);
    search.dispose();
  });

  test("in a pane's search the exact title comes first, then words and meaning fused, so a page only meaning found can beat weak word matches", () async {
    final relay = TabSearchRelay()..scores = {'c': .6, 'b': .5};
    final search = TabSearch(relay.api, pause: Duration.zero);
    final a = browserTab('a', 'Chicken curry', 'https://food.test/a');
    final b = browserTab('b', 'Stir fry', 'https://food.test/b');
    final c = browserTab('c', 'Japanese cooking', 'https://food.test/c');
    final d = browserTab('d', 'Tax return', 'https://tax.test/');
    final rice = browserTab('rice', 'Rice', 'https://shop.test/');
    final cooker = browserTab('cooker', 'Rice cooker', 'https://shop.test/c');
    final tabs = [a, b, c, d, cooker, rice];
    search
      ..show(InPane(d, const []))
      ..follow(tabs);
    for (final tab in tabs) {
      readTabPage(search, tab, tab == c || tab == d ? 'Nothing here' : 'rice');
    }

    search.type('rice');
    expect(resultTitles(search), [
      'Rice',
      'Rice cooker',
      'Chicken curry',
      'Stir fry',
    ]);
    await _settle();
    // Stir fry: words rank 3, meaning rank 2; Japanese cooking: meaning rank
    // 1 only; Chicken curry: words rank 3 only.
    expect(resultTitles(search), [
      'Rice',
      'Rice cooker',
      'Stir fry',
      'Japanese cooking',
      'Chicken curry',
    ]);
    expect(search.note, isNull);

    search.type('rice cooker');
    await _settle();
    expect(resultTitles(search).first, 'Rice cooker');
    search.dispose();
  });

  test('a site picked before for the text comes first, in the toolbar '
      'only among its kind of match, and the title match stays', () async {
    SharedPreferences.setMockInitialValues({});
    final relay = TabSearchRelay()..scores = {'bowl': .7};
    final search = TabSearch(
      relay.api,
      pause: Duration.zero,
      picks: TabPicks(await SharedPreferences.getInstance()),
    );
    final rice = browserTab('rice', 'Rice', 'https://shop.test/');
    final fried = browserTab('fried', 'Fried rice', 'https://food.test/');
    final bowl = browserTab('bowl', 'Bowl', 'https://bowl.test/');
    final own = browserTab('own', 'Home', 'https://home.test/');
    final tabs = [rice, fried, bowl, own];
    search.follow(tabs);
    for (final tab in tabs) {
      readTabPage(search, tab, 'Nothing here');
    }
    for (final tab in [fried, bowl]) {
      search
        ..show()
        ..type('rice');
      await _settle();
      search.pick(tab);
      expect(search.open, isFalse);
    }

    search
      ..show(InPane(own, const []))
      ..type('ric');
    await _settle();
    expect(resultTitles(search), ['Fried rice', 'Bowl', 'Rice']);
    expect(search.titleMatch, rice);

    // Bowl matches by meaning only, so it stays after the word matches.
    search
      ..show(InToolbar(own))
      ..type('ric');
    await _settle();
    expect(resultTitles(search), ['Fried rice', 'Rice', 'Bowl']);
    search.dispose();
  });

  test(
    "the toolbar's search leaves out the selected tab, keeps word matches "
    'in place as meaning answers, and asks nothing about an address',
    () async {
      final relay = TabSearchRelay()..scores = {'c': .6, 'b': .5};
      final search = TabSearch(relay.api, pause: Duration.zero);
      final a = browserTab('a', 'Chicken curry', 'https://food.test/a');
      final b = browserTab('b', 'Stir fry', 'https://food.test/b');
      final c = browserTab('c', 'Japanese cooking', 'https://food.test/c');
      final rice = browserTab('rice', 'Rice', 'https://shop.test/');
      final cooker = browserTab('cooker', 'Rice cooker', 'https://shop.test/c');
      final tabs = [a, b, c, cooker, rice];
      search.follow(tabs);
      for (final tab in tabs) {
        readTabPage(search, tab, tab == c ? 'Nothing here' : 'rice');
      }
      search.show(InToolbar(cooker));

      search.type('rice');
      expect(resultTitles(search), ['Rice', 'Chicken curry', 'Stir fry']);
      expect(search.titleMatch, rice);
      await _settle();
      expect(resultTitles(search), [
        'Rice',
        'Chicken curry',
        'Stir fry',
        'Japanese cooking',
      ]);

      search.type('shop.test');
      await _settle();
      expect(resultTitles(search), ['Rice']);
      expect(search.titleMatch, isNull);
      expect(relay.queries, ['rice']);
      search.dispose();
    },
  );

  test('one question runs at a time: the newest query is asked next, those between never, and a late answer is dropped', () async {
    final relay = TabSearchRelay()
      ..answers['g'] = {'a': .9}
      ..answers['guitar'] = {'b': .9}
      ..hold = Completer();
    final search = TabSearch(relay.api, pause: Duration.zero)..show();
    final a = browserTab('a', 'Tax return', 'https://tax.test/');
    final b = browserTab('b', 'Chords', 'https://music.test/');
    search.follow([a, b]);
    readTabPage(search, a, 'Forms');
    readTabPage(search, b, 'Strumming');
    final shown = <List<String>>[];
    search.addListener(() => shown.add(resultTitles(search)));

    search.type('g');
    await _settle();
    for (final query in ['gu', 'gui', 'guitar']) {
      search.type(query);
      await _settle();
    }
    expect(relay.queries, ['g']);
    relay.hold!.complete();
    await _settle();
    expect(relay.queries, ['g', 'guitar']);
    expect(resultTitles(search), ['Chords']);
    expect(shown.any((titles) => titles.contains('Tax return')), isFalse);
    search.dispose();
  });

  test('nothing is asked while an input method composes; committing asks, even one letter or two', () async {
    final relay = TabSearchRelay();
    final search = TabSearch(relay.api, pause: Duration.zero)..show();
    final a = browserTab('a', 'りんごの品種', 'https://fruit.test/');
    search.follow([a]);
    readTabPage(search, a, '青森のりんご');

    search.type('りん', composing: true);
    await _settle();
    search.type('りんご', composing: true);
    await _settle();
    expect(relay.queries, isEmpty);
    expect(resultTitles(search), ['りんごの品種']);
    search.type('りんご');
    await _settle();
    search.type('猫');
    await _settle();
    search.type('AI');
    await _settle();
    expect(relay.queries, ['りんご', '猫', 'AI']);
    search.dispose();
  });

  test('Relay forgets the page of a tab that closes', () async {
    final relay = TabSearchRelay();
    final search = TabSearch(relay.api);
    final a = browserTab('a', 'Notes', 'https://notes.test/');
    final b = browserTab('b', 'Mail', 'https://mail.test/');
    search.follow([a, b]);
    readTabPage(search, a, 'Groceries');
    readTabPage(search, b, 'Inbox');
    search.follow([a]);
    await _settle();
    expect(relay.forgot, ['b']);
    search.dispose();
  });

  test(
    'Relay forgets a page its tab left in place until the next read',
    () async {
      final relay = TabSearchRelay();
      final search = TabSearch(relay.api);
      final tab = browserTab('a', 'Video', 'https://video.test/a');
      search.follow([tab]);
      readTabPage(search, tab, 'Cooking');
      (tab.page as FakePage).url = 'https://video.test/b';
      search.follow([tab]);
      await _settle();
      expect(relay.forgot, ['a']);
      readTabPage(search, tab, 'Gardening');
      await _settle();
      expect(relay.shared, ['a Cooking', 'a Gardening']);
      search.dispose();
    },
  );

  test('a restored tab matches by the meaning Relay kept until a page it may not share is read', () async {
    final relay = TabSearchRelay()
      ..held.add('kept')
      ..scores = {'kept': .8, 'gone': .8};
    final search = TabSearch(relay.api, pause: Duration.zero)..show();
    WorkspaceTab restored(String id, String title, {bool vpn = false}) =>
        WorkspaceTab(
          id: id,
          appId: 'browser',
          isBrowser: true,
          route: vpn ? BrowserRoute.vpn : BrowserRoute.device,
        )..unloaded = UnloadedPage(url: 'https://$id.test/', title: title);
    final kept = restored('kept', 'Fruit');
    final gone = restored('gone', 'Vegetables');
    search.follow([kept, gone, restored('vpn', 'Private', vpn: true)]);
    search.type('apple');
    await _settle();
    expect(resultTitles(search), ['Fruit']);
    expect(relay.asked.single, ['kept', 'gone']);
    expect(relay.shared, isEmpty, reason: 'a restored tab has no text');

    readTabPage(search, kept, 'Sign in', more: {'password': true});
    await _settle();
    expect(relay.forgot, ['kept']);
    search.type('apples');
    await _settle();
    expect(search.results, isEmpty);

    search.follow([kept]);
    await _settle();
    expect(relay.forgot, ['kept', 'gone', 'vpn']);
    search.dispose();
  });

  test('a title or address word a typo away matches, short words only exactly, page text never', () {
    final search = TabSearch(
      TabSearchRelay().api,
      pause: const Duration(days: 1),
    )..show();
    final tabs = [
      browserTab('h', 'Harmonic drive teardown', 'https://gears.test/'),
      browserTab('g', 'relay', 'https://github.com/x/relay'),
      browserTab('a', 'Apple orchard', 'https://farm.test/'),
      browserTab('m', 'Lean Manufacturing', 'https://factory.test/'),
      browserTab('c', 'Cat photos', 'https://pets.test/'),
      browserTab('b', 'Bank', 'https://money.test/'),
      browserTab('n', 'Notes', 'https://notes.test/'),
    ];
    search.follow(tabs);
    readTabPage(search, tabs.last, 'harmonic orchard bank');

    for (final (query, title) in [
      ('harmonci', 'Harmonic drive teardown'),
      ('githbu', 'relay'),
      ('applle', 'Apple orchard'),
      ('manufaturing', 'Lean Manufacturing'),
      ('bnak', 'Bank'),
    ]) {
      search.type(query);
      expect(resultTitles(search), [title], reason: query);
    }
    for (final query in ['cta', 'bnka']) {
      search.type(query);
      expect(search.results, isEmpty, reason: query);
    }
    search.dispose();
  });

  test(
    'pages Relay forgot are shared again once, then it asks again',
    () async {
      final relay = TabSearchRelay()
        ..scores = {'a': .7, 'vpn': .9, 'login': .9};
      final search = TabSearch(relay.api, pause: Duration.zero)..show();
      final a = browserTab('a', 'Guitar lesson', 'https://video.test/a');
      final vpn = browserTab('vpn', 'Bank', 'https://bank.test/', vpn: true);
      final login = browserTab('login', 'Sign in', 'https://mail.test/');
      search.follow([a, vpn, login]);
      readTabPage(search, a, 'Three chords');
      readTabPage(search, vpn, 'Balance');
      readTabPage(search, login, 'Inbox', more: {'password': true});
      await _settle();
      relay.held.clear();

      search.type('music');
      await _settle();
      expect(relay.asked, [
        ['a'],
        ['a'],
      ]);
      expect(relay.shared, ['a Three chords', 'a Three chords']);
      expect(resultTitles(search), ['Guitar lesson']);
      search.dispose();
    },
  );

  test('a page counts only while its tab shows it, and opening the search reads it again', () async {
    final relay = TabSearchRelay()..scores = {'a': .7};
    final search = TabSearch(relay.api, pause: Duration.zero);
    final a = browserTab('a', 'Shop', 'https://shop.test/chair');
    final vpn = browserTab('vpn', 'Bank', 'https://bank.test/a', vpn: true);
    search.follow([a, vpn]);
    readTabPage(search, a, 'Office chair');
    readTabPage(search, vpn, 'Balance');
    (a.page! as FakePage).url = 'https://shop.test/desk';
    (vpn.page! as FakePage).url = 'https://bank.test/b';

    search.type('chair');
    await _settle();
    expect(search.results, isEmpty);
    expect(relay.asked, isEmpty);

    // The fake page's read finds "Desk: 150 by 80 cm".
    search.show();
    await _settle();
    search.type('150');
    expect(resultTitles(search), ['Shop', 'Bank']);
    expect(relay.shared, ['a Office chair', 'a Desk: 150 by 80 cm']);
    search.dispose();
  });

  test(
    'when meaning search is unavailable, a note says why and words still match',
    () async {
      final relay = TabSearchRelay()
        ..failure = http.Response(
          jsonEncode({
            'error': 'Matching words only: the meaning model is loading.',
          }),
          503,
        );
      final search = TabSearch(relay.api, pause: Duration.zero)..show();
      final a = browserTab('a', 'Chicken curry', 'https://food.test/a');
      search.follow([a]);
      readTabPage(search, a, 'Rice');

      search.type('curry');
      await _settle();
      expect(resultTitles(search), ['Chicken curry']);
      expect(search.note, 'Matching words only: the meaning model is loading.');
      search.hide();
      expect(search.note, isNull);

      // With no page to share nothing is asked, and no older note stays.
      search
        ..show()
        ..type('curry');
      await _settle();
      expect(search.note, isNotNull);
      search.follow([
        browserTab('vpn', 'Curry house', 'https://x.test/', vpn: true),
      ]);
      search.type('curry');
      await _settle();
      expect(search.note, isNull);
      search.dispose();
    },
  );

  test('meaning search reads as not set up, off or on, and turns on for every device', () async {
    final relay = TabSearchRelay()..meaningState = 'absent';
    final search = TabSearch(relay.api);
    await search.readMeaning();
    expect(search.meaningOn, isNull);
    relay.meaningState = 'off';
    await search.readMeaning();
    expect(search.meaningOn, isFalse);
    await search.turnMeaning(true);
    expect(relay.turned, [true]);
    expect(search.meaningOn, isTrue);
    search.dispose();
  });
}
