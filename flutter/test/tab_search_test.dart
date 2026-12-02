import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/page_surface.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/tab_search.dart';
import 'package:relay_flutter/workspace.dart';

import 'support/fake_page.dart';

/// Relay's side of the tab search: the pages shared with it and its answers.
class _Relay {
  final shared = <String>[];
  final asked = <List<String>>[];
  final held = <String>{};
  Map<String, double> scores = {};
  http.Response? failure;
  late final api = RelayApi(
    Uri.parse('http://localhost:3250'),
    client: MockClient((request) async {
      final path = request.url.path, body = jsonDecode(request.body) as Json;
      if (path.startsWith('/api/tab-search/pages/')) {
        final id = path.split('/').last;
        shared.add('$id ${body['text']}');
        held.add(id);
        return http.Response('', 204);
      }
      if (failure case final failure?) return failure;
      final ids = (body['tabIds'] as List).cast<String>();
      asked.add(ids);
      return http.Response(
        jsonEncode({
          'scores': {
            for (final id in ids)
              if (held.contains(id) && scores[id] != null) id: scores[id],
          },
          'missing': [
            for (final id in ids)
              if (!held.contains(id)) id,
          ],
        }),
        200,
      );
    }),
  );
}

WorkspaceTab _browser(String id, String title, String url, {bool vpn = false}) {
  final tab = WorkspaceTab(id: id, appId: 'browser', isBrowser: true, vpn: vpn);
  tab.page = FakePage(
    PageSpec(
      id: id,
      appId: 'browser',
      name: title,
      sessionId: 'session',
      relayOrigin: Uri.parse('http://localhost:3250'),
    ),
    (_) {},
  )..url = url;
  return tab;
}

/// Reads [tab]'s page as loading it would, with [text].
void _read(TabSearch search, WorkspaceTab tab, String text, {Json? more}) =>
    search.pageRead(tab.id, tab.vpn, {
      'url': tab.address,
      'title': tab.title,
      'text': text,
      ...?more,
    });

List<String> _titles(TabSearch search) => [
  for (final tab in search.results) tab.title,
];

Future<void> _settle() =>
    Future<void>.delayed(const Duration(milliseconds: 20));

void main() {
  test(
    'words match titles, addresses and page text at once, app tabs by title',
    () {
      final search = TabSearch(_Relay().api)..show();
      final curry = _browser('curry', 'Chicken curry', 'https://food.test/a');
      final rice = _browser('rice', 'Dinner', 'https://food.test/b');
      final code = _browser('code', 'relay', 'https://github.com/x/relay');
      search.follow([
        curry,
        rice,
        code,
        WorkspaceTab(appId: 'research', name: 'Desk report'),
        WorkspaceTab(),
      ]);
      _read(search, curry, 'Simmer with carrots');
      _read(search, rice, 'Rice and chicken curry');

      search.type('curry');
      expect(_titles(search), ['Chicken curry', 'Dinner']);
      search.type('chicken carrots');
      expect(_titles(search), ['Chicken curry']);
      search.type('github');
      expect(_titles(search), ['relay']);
      search.type('ghub');
      expect(_titles(search), ['relay']);
      search.type('desk');
      expect(_titles(search), ['Desk report']);
      search.type('new tab');
      expect(search.results, isEmpty);
      search.dispose();
    },
  );

  test('only http pages outside VPN tabs without a password field are shared, once each', () async {
    final relay = _Relay();
    final search = TabSearch(relay.api)..show();
    final open = _browser('open', 'Notes', 'https://notes.test/');
    final vpn = _browser('vpn', 'Bank', 'https://bank.test/', vpn: true);
    final login = _browser('login', 'Sign in', 'https://mail.test/');
    final file = _browser('file', 'Local', 'file:///report.html');
    search.follow([open, vpn, login, file]);
    _read(search, open, 'Groceries');
    _read(search, open, 'Groceries');
    _read(search, vpn, 'Balance');
    _read(search, login, 'Password', more: {'password': true});
    _read(search, file, 'Draft');
    _read(search, open, 'Groceries and milk');
    await _settle();
    expect(relay.shared, ['open Groceries', 'open Groceries and milk']);

    search.type('balance');
    expect(_titles(search), ['Bank']);
    search.dispose();
  });

  test('after the pause, meaning orders tabs with the same words and adds pages no word matched', () async {
    final relay = _Relay()..scores = {'b': .6, 'a': .4, 'c': .5};
    final search = TabSearch(relay.api, pause: Duration.zero)..show();
    final a = _browser('a', 'Chicken curry', 'https://food.test/a');
    final b = _browser('b', 'Stir fry', 'https://food.test/b');
    final c = _browser('c', 'Japanese cooking', 'https://food.test/c');
    final d = _browser('d', 'Tax return', 'https://tax.test/');
    final cooker = _browser('cooker', 'Rice cooker', 'https://shop.test/');
    final tabs = [a, b, c, d, cooker];
    search.follow(tabs);
    for (final tab in tabs) {
      _read(search, tab, tab == c || tab == d ? 'Nothing here' : 'rice');
    }

    search.type('rice');
    expect(_titles(search), ['Rice cooker', 'Chicken curry', 'Stir fry']);
    await _settle();
    expect(_titles(search), [
      'Rice cooker',
      'Stir fry',
      'Chicken curry',
      'Japanese cooking',
    ]);
    expect(search.note, isNull);
    search.dispose();
  });

  test(
    'pages Relay forgot are shared again once, then it asks again',
    () async {
      final relay = _Relay()..scores = {'a': .7, 'vpn': .9, 'login': .9};
      final search = TabSearch(relay.api, pause: Duration.zero)..show();
      final a = _browser('a', 'Guitar lesson', 'https://video.test/a');
      final vpn = _browser('vpn', 'Bank', 'https://bank.test/', vpn: true);
      final login = _browser('login', 'Sign in', 'https://mail.test/');
      search.follow([a, vpn, login]);
      _read(search, a, 'Three chords');
      _read(search, vpn, 'Balance');
      _read(search, login, 'Inbox', more: {'password': true});
      await _settle();
      relay.held.clear();

      search.type('music');
      await _settle();
      expect(relay.asked, [
        ['a'],
        ['a'],
      ]);
      expect(relay.shared, ['a Three chords', 'a Three chords']);
      expect(_titles(search), ['Guitar lesson']);
      search.dispose();
    },
  );

  test('a page counts only while its tab shows it, and opening the search reads it again', () async {
    final relay = _Relay()..scores = {'a': .7};
    final search = TabSearch(relay.api, pause: Duration.zero);
    final a = _browser('a', 'Shop', 'https://shop.test/chair');
    final vpn = _browser('vpn', 'Bank', 'https://bank.test/a', vpn: true);
    search.follow([a, vpn]);
    _read(search, a, 'Office chair');
    _read(search, vpn, 'Balance');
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
    expect(_titles(search), ['Shop', 'Bank']);
    expect(relay.shared, ['a Office chair', 'a Desk: 150 by 80 cm']);
    search.dispose();
  });

  test(
    'when meaning search is unavailable, a note says why and words still match',
    () async {
      final relay = _Relay()
        ..failure = http.Response(
          jsonEncode({
            'error': 'Matching words only. NordVPN is not connected.',
          }),
          503,
        );
      final search = TabSearch(relay.api, pause: Duration.zero)..show();
      final a = _browser('a', 'Chicken curry', 'https://food.test/a');
      search.follow([a]);
      _read(search, a, 'Rice');

      search.type('curry');
      await _settle();
      expect(_titles(search), ['Chicken curry']);
      expect(search.note, 'Matching words only. NordVPN is not connected.');
      search.hide();
      expect(search.note, isNull);

      // With no page to share nothing is asked, and no older note stays.
      search
        ..show()
        ..type('curry');
      await _settle();
      expect(search.note, isNotNull);
      search.follow([
        _browser('vpn', 'Curry house', 'https://x.test/', vpn: true),
      ]);
      search.type('curry');
      await _settle();
      expect(search.note, isNull);
      search.dispose();
    },
  );

  testWidgets(
    'the search icon opens a field whose results pick a tab, and Esc closes it',
    (tester) async {
      final search = TabSearch(_Relay().api, pause: const Duration(days: 1));
      final tabs = [
        _browser('a', 'Chicken curry', 'https://food.test/a'),
        _browser('b', 'Curry house', 'https://food.test/b'),
      ];
      search.follow(tabs);
      final picked = <String>[];
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            appBar: AppBar(
              actions: [
                TabSearchField(search, onSelect: (tab) => picked.add(tab.id)),
              ],
            ),
          ),
        ),
      );

      await tester.tap(find.byTooltip('Search tabs'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), 'curry');
      await tester.pump();
      expect(find.text('Curry house'), findsOneWidget);
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(picked, ['b']);
      expect(search.open, isFalse);
      expect(find.byType(TextField), findsNothing);

      await tester.tap(find.byTooltip('Search tabs'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), 'curry');
      await tester.pump();
      await tester.tap(find.text('Chicken curry'));
      await tester.pumpAndSettle();
      expect(picked, ['b', 'a']);

      await tester.tap(find.byTooltip('Search tabs'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), 'curry');
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      expect(search.open, isFalse);
      expect(search.query, '');
      expect(find.text('Curry house'), findsNothing);
      search.dispose();
    },
  );

  testWidgets(
    'Ctrl+Shift+F takes the keyboard from another field to the search',
    (tester) async {
      final search = TabSearch(_Relay().api, pause: const Duration(days: 1));
      search.follow([_browser('a', 'Chicken curry', 'https://food.test/a')]);
      final chat = FocusNode();
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            appBar: AppBar(actions: [TabSearchField(search, onSelect: (_) {})]),
            body: TextField(focusNode: chat),
          ),
        ),
      );
      chat.requestFocus();
      await tester.pump();

      await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
      await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
      await tester.sendKeyEvent(LogicalKeyboardKey.keyF);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);
      await tester.pumpAndSettle();
      expect(search.open, isTrue);
      expect(chat.hasFocus, isFalse);
      // Typed text goes where the keyboard is, without a tap.
      tester.testTextInput.enterText('curry');
      await tester.pump();
      expect(find.text('Chicken curry'), findsOneWidget);
      chat.dispose();
      search.dispose();
    },
  );
}
