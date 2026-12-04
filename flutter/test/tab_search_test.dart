import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/browser_route.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/split_layout.dart';
import 'package:relay_flutter/tab_pictures.dart';
import 'package:relay_flutter/tab_search.dart';
import 'package:relay_flutter/tab_search_box.dart';
import 'package:relay_flutter/workspace.dart';

import 'support/browser_tab.dart';
import 'support/fake_page.dart';
import 'support/fixture.dart';

/// Relay's side of the tab search: the pages shared with it and its answers.
class _Relay {
  final shared = <String>[];
  final forgot = <String>[];
  final asked = <List<String>>[];
  final queries = <String>[];
  final held = <String>{};
  Map<String, double> scores = {};

  /// Scores for one query, in place of [scores].
  final answers = <String, Map<String, double>>{};

  /// When set, meaning answers wait for it.
  Completer<void>? hold;
  http.Response? failure;

  /// The state Relay's status reports, and each turn of meaning search.
  String meaningState = 'ready';
  final turned = <bool>[];
  late final api = RelayApi(
    Uri.parse('http://localhost:3250'),
    client: MockClient((request) async {
      final path = request.url.path;
      if (path == '/api/tab-search/meaning') {
        final on = (jsonDecode(request.body) as Json)['on'] as bool;
        turned.add(on);
        meaningState = on ? 'starting' : 'off';
      }
      if (path == '/api/tab-search/status' ||
          path == '/api/tab-search/meaning') {
        return http.Response(jsonEncode({'state': meaningState}), 200);
      }
      if (path.startsWith('/api/tab-search/pages/')) {
        final id = path.split('/').last;
        if (request.method == 'DELETE') {
          forgot.add(id);
          held.remove(id);
          return http.Response('', 204);
        }
        shared.add('$id ${(jsonDecode(request.body) as Json)['text']}');
        held.add(id);
        return http.Response('', 204);
      }
      final body = jsonDecode(request.body) as Json;
      final query = body['query'] as String;
      queries.add(query);
      if (hold case final hold?) await hold.future;
      if (failure case final failure?) return failure;
      final ids = (body['tabIds'] as List).cast<String>();
      asked.add(ids);
      final scores = answers[query] ?? this.scores;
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

  test("a split pane's search lists every tab it can show until the user "
      'types, never those the split shows, and the toolbar takes it over', () {
    final search = TabSearch(_Relay().api);
    final chicken = browserTab('a', 'Chicken curry', 'https://food.test/a');
    final thai = browserTab('b', 'Thai curry', 'https://food.test/b');
    final rice = browserTab('c', 'Rice curry', 'https://food.test/c');
    search.follow([chicken, thai, rice, WorkspaceTab()]);

    search.show(pane: thai, shownInSplit: [thai]);
    expect(search.pane, thai);
    expect(_titles(search), ['Chicken curry', 'Rice curry']);
    search.type('curry');
    expect(_titles(search), ['Chicken curry', 'Rice curry']);
    search.type('rice');
    expect(_titles(search), ['Rice curry']);

    search.show();
    expect((search.pane, search.query), (null, ''));
    expect(search.results, isEmpty);
    search.type('thai');
    expect(_titles(search), ['Thai curry']);
    search.dispose();
  });

  test('only http pages outside VPN tabs without a password field are shared, once each', () async {
    final relay = _Relay();
    final search = TabSearch(relay.api)..show();
    final open = browserTab('open', 'Notes', 'https://notes.test/');
    final vpn = browserTab('vpn', 'Bank', 'https://bank.test/', vpn: true);
    final login = browserTab('login', 'Sign in', 'https://mail.test/');
    final file = browserTab('file', 'Local', 'file:///report.html');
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

  test('the exact title comes first, then words and meaning fused, so a page only meaning found can beat weak word matches', () async {
    final relay = _Relay()..scores = {'c': .6, 'b': .5};
    final search = TabSearch(relay.api, pause: Duration.zero)..show();
    final a = browserTab('a', 'Chicken curry', 'https://food.test/a');
    final b = browserTab('b', 'Stir fry', 'https://food.test/b');
    final c = browserTab('c', 'Japanese cooking', 'https://food.test/c');
    final d = browserTab('d', 'Tax return', 'https://tax.test/');
    final rice = browserTab('rice', 'Rice', 'https://shop.test/');
    final cooker = browserTab('cooker', 'Rice cooker', 'https://shop.test/c');
    final tabs = [a, b, c, d, cooker, rice];
    search.follow(tabs);
    for (final tab in tabs) {
      _read(search, tab, tab == c || tab == d ? 'Nothing here' : 'rice');
    }

    search.type('rice');
    expect(_titles(search), [
      'Rice',
      'Rice cooker',
      'Chicken curry',
      'Stir fry',
    ]);
    await _settle();
    // Stir fry: words rank 3, meaning rank 2; Japanese cooking: meaning rank
    // 1 only; Chicken curry: words rank 3 only.
    expect(_titles(search), [
      'Rice',
      'Rice cooker',
      'Stir fry',
      'Japanese cooking',
      'Chicken curry',
    ]);
    expect(search.note, isNull);

    search.type('rice cooker');
    await _settle();
    expect(_titles(search).first, 'Rice cooker');
    search.dispose();
  });

  test('one question runs at a time: the newest query is asked next, those between never, and a late answer is dropped', () async {
    final relay = _Relay()
      ..answers['g'] = {'a': .9}
      ..answers['guitar'] = {'b': .9}
      ..hold = Completer();
    final search = TabSearch(relay.api, pause: Duration.zero)..show();
    final a = browserTab('a', 'Tax return', 'https://tax.test/');
    final b = browserTab('b', 'Chords', 'https://music.test/');
    search.follow([a, b]);
    _read(search, a, 'Forms');
    _read(search, b, 'Strumming');
    final shown = <List<String>>[];
    search.addListener(() => shown.add(_titles(search)));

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
    expect(_titles(search), ['Chords']);
    expect(shown.any((titles) => titles.contains('Tax return')), isFalse);
    search.dispose();
  });

  test('nothing is asked while an input method composes; committing asks, even one letter or two', () async {
    final relay = _Relay();
    final search = TabSearch(relay.api, pause: Duration.zero)..show();
    final a = browserTab('a', 'りんごの品種', 'https://fruit.test/');
    search.follow([a]);
    _read(search, a, '青森のりんご');

    search.type('りん', composing: true);
    await _settle();
    search.type('りんご', composing: true);
    await _settle();
    expect(relay.queries, isEmpty);
    expect(_titles(search), ['りんごの品種']);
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
    final relay = _Relay();
    final search = TabSearch(relay.api);
    final a = browserTab('a', 'Notes', 'https://notes.test/');
    final b = browserTab('b', 'Mail', 'https://mail.test/');
    search.follow([a, b]);
    _read(search, a, 'Groceries');
    _read(search, b, 'Inbox');
    search.follow([a]);
    await _settle();
    expect(relay.forgot, ['b']);
    search.dispose();
  });

  test(
    'Relay forgets a page its tab left in place until the next read',
    () async {
      final relay = _Relay();
      final search = TabSearch(relay.api);
      final tab = browserTab('a', 'Video', 'https://video.test/a');
      search.follow([tab]);
      _read(search, tab, 'Cooking');
      (tab.page as FakePage).url = 'https://video.test/b';
      search.follow([tab]);
      await _settle();
      expect(relay.forgot, ['a']);
      _read(search, tab, 'Gardening');
      await _settle();
      expect(relay.shared, ['a Cooking', 'a Gardening']);
      search.dispose();
    },
  );

  test('a restored tab matches by the meaning Relay kept until a page it may not share is read', () async {
    final relay = _Relay()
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
    expect(_titles(search), ['Fruit']);
    expect(relay.asked.single, ['kept', 'gone']);
    expect(relay.shared, isEmpty, reason: 'a restored tab has no text');

    _read(search, kept, 'Sign in', more: {'password': true});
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
    final search = TabSearch(_Relay().api, pause: const Duration(days: 1))
      ..show();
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
    _read(search, tabs.last, 'harmonic orchard bank');

    for (final (query, title) in [
      ('harmonci', 'Harmonic drive teardown'),
      ('githbu', 'relay'),
      ('applle', 'Apple orchard'),
      ('manufaturing', 'Lean Manufacturing'),
      ('bnak', 'Bank'),
    ]) {
      search.type(query);
      expect(_titles(search), [title], reason: query);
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
      final relay = _Relay()..scores = {'a': .7, 'vpn': .9, 'login': .9};
      final search = TabSearch(relay.api, pause: Duration.zero)..show();
      final a = browserTab('a', 'Guitar lesson', 'https://video.test/a');
      final vpn = browserTab('vpn', 'Bank', 'https://bank.test/', vpn: true);
      final login = browserTab('login', 'Sign in', 'https://mail.test/');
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
    final a = browserTab('a', 'Shop', 'https://shop.test/chair');
    final vpn = browserTab('vpn', 'Bank', 'https://bank.test/a', vpn: true);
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
            'error': 'Matching words only: the meaning model is loading.',
          }),
          503,
        );
      final search = TabSearch(relay.api, pause: Duration.zero)..show();
      final a = browserTab('a', 'Chicken curry', 'https://food.test/a');
      search.follow([a]);
      _read(search, a, 'Rice');

      search.type('curry');
      await _settle();
      expect(_titles(search), ['Chicken curry']);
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
    final relay = _Relay()..meaningState = 'absent';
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

  testWidgets(
    'the Relay mark opens a field whose results pick a tab, and Esc closes it',
    (tester) async {
      final search = TabSearch(_Relay().api, pause: const Duration(days: 1));
      final tabs = [
        browserTab('a', 'Chicken curry', 'https://food.test/a'),
        browserTab('b', 'Thai curry', 'https://food.test/b'),
      ];
      search.follow(tabs);
      final picked = <String>[];
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            appBar: AppBar(
              actions: [
                TabSearchField(
                  search,
                  onSelect: (tab) => picked.add(tab.id),
                  child: const Text('Relay'),
                ),
              ],
            ),
          ),
        ),
      );

      await tester.tap(find.byTooltip('Search tabs'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), 'curry');
      await tester.pump();
      expect(find.text('Thai curry'), findsOneWidget);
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
      expect(find.text('Thai curry'), findsNothing);
      search.dispose();
    },
  );

  testWidgets(
    'Ctrl+Shift+F, or Cmd+Shift+F on the Mac, takes the keyboard from '
    'another field to the search',
    (tester) async {
      final search = TabSearch(_Relay().api, pause: const Duration(days: 1));
      search.follow([browserTab('a', 'Chicken curry', 'https://food.test/a')]);
      final chat = FocusNode();
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            appBar: AppBar(
              actions: [
                TabSearchField(
                  search,
                  onSelect: (_) {},
                  child: const Text('Relay'),
                ),
              ],
            ),
            body: TextField(focusNode: chat),
          ),
        ),
      );
      chat.requestFocus();
      await tester.pump();

      Future<void> pressWith(LogicalKeyboardKey modifier) async {
        await tester.sendKeyDownEvent(modifier);
        await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
        await tester.sendKeyEvent(LogicalKeyboardKey.keyF);
        await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
        await tester.sendKeyUpEvent(modifier);
        await tester.pumpAndSettle();
      }

      final mac = defaultTargetPlatform == TargetPlatform.macOS;
      // The other platform's shortcut leaves the search closed.
      await pressWith(
        mac ? LogicalKeyboardKey.controlLeft : LogicalKeyboardKey.metaLeft,
      );
      expect(search.open, isFalse);
      await pressWith(
        mac ? LogicalKeyboardKey.metaLeft : LogicalKeyboardKey.controlLeft,
      );
      expect(search.open, isTrue);
      expect(chat.hasFocus, isFalse);
      // Typed text goes where the keyboard is, without a tap.
      tester.testTextInput.enterText('curry');
      await tester.pump();
      expect(find.text('Chicken curry'), findsOneWidget);
      chat.dispose();
      search.dispose();
    },
    variant: TargetPlatformVariant({
      TargetPlatform.windows,
      TargetPlatform.macOS,
    }),
  );

  testWidgets(
    'the highlight stays on the tab the user moved it to when meaning answers',
    (tester) async {
      final relay = _Relay()
        ..scores = {'spice': .9}
        ..hold = Completer();
      final search = TabSearch(relay.api, pause: Duration.zero);
      final tabs = [
        browserTab('spice', 'Spice market', 'https://food.test/s'),
        browserTab('a', 'Chicken curry', 'https://food.test/a'),
        browserTab('b', 'Thai curry', 'https://food.test/b'),
      ];
      search.follow(tabs);
      for (final tab in tabs) {
        _read(search, tab, 'Dinner');
      }
      final picked = <String>[];
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            appBar: AppBar(
              actions: [
                TabSearchField(
                  search,
                  onSelect: (tab) => picked.add(tab.id),
                  child: const Text('Relay'),
                ),
              ],
            ),
          ),
        ),
      );
      String highlighted() => tester
          .widgetList<ListTile>(find.byType(ListTile))
          .firstWhere((tile) => tile.selected)
          .title
          .toString();

      await tester.tap(find.byTooltip('Search tabs'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), 'curry');
      await tester.pump();
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
      await tester.pump();
      expect(highlighted(), contains('Thai curry'));
      relay.hold!.complete();
      await tester.pump();
      await tester.pump();
      expect(_titles(search), ['Spice market', 'Chicken curry', 'Thai curry']);
      expect(highlighted(), contains('Thai curry'));
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(picked, ['b']);
      search.dispose();
    },
  );

  testWidgets('the highlighted result shows its tab\'s picture', (
    tester,
  ) async {
    final search = TabSearch(_Relay().api, pause: const Duration(days: 1));
    addTearDown(search.dispose);
    final tabs = [
      browserTab('a', 'Chicken curry', 'https://food.test/a'),
      browserTab('b', 'Thai curry', 'https://food.test/b'),
    ];
    for (final (i, tab) in tabs.indexed) {
      (tab.page as FakePage).picture = (
        jpeg: Uint8List.fromList([i]),
        password: false,
      );
    }
    search.follow(tabs);
    final f = Fixture();
    addTearDown(f.w.dispose);
    final folder = Directory.systemTemp.createTempSync('tab-pictures');
    addTearDown(() => folder.deleteSync(recursive: true));
    final pictures = (await tester.runAsync(
      () => TabPictures.open(f.w, folder),
    ))!;
    addTearDown(pictures.dispose);
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          appBar: AppBar(
            actions: [
              TabSearchField(
                search,
                onSelect: (_) {},
                pictures: pictures,
                child: const Text('Relay'),
              ),
            ],
          ),
        ),
      ),
    );
    List<int>? shown() =>
        switch (tester.widgetList<Image>(find.byType(Image))) {
          final images when images.length == 1 =>
            (images.single.image as MemoryImage).bytes,
          _ => null,
        };

    await tester.tap(find.byTooltip('Search tabs'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'curry');
    await tester.pump();
    expect(shown(), isNull, reason: 'Captured once the highlight rests.');
    await tester.pump(const Duration(milliseconds: 200));
    await tester.pump();
    expect(shown(), [0]);
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 200));
    await tester.pump();
    expect(shown(), [1]);
    expect([for (final tab in tabs) (tab.page as FakePage).previews], [1, 1]);
  });

  testWidgets('the results stay inside the window wherever the field is', (
    tester,
  ) async {
    final search = TabSearch(_Relay().api, pause: const Duration(days: 1));
    addTearDown(search.dispose);
    search.follow([browserTab('a', 'Chicken curry', 'https://food.test/a')]);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    // A phone, and a Mac window with the field at the toolbar's left.
    for (final window in const [Size(360, 640), Size(1200, 800)]) {
      tester.view.physicalSize = window;
      for (final side in const [Alignment.topLeft, Alignment.topRight]) {
        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: Align(
                alignment: side,
                child: TabSearchField(
                  search,
                  onSelect: (_) {},
                  child: const Text('Relay'),
                ),
              ),
            ),
          ),
        );
        await tester.tap(find.byTooltip('Search tabs'));
        await tester.pumpAndSettle();
        await tester.enterText(find.byType(TextField), 'curry');
        await tester.pump();
        final list = tester.getRect(find.byType(ListView));
        final where = '$window, $side: $list';
        expect(list.left, greaterThanOrEqualTo(0), reason: where);
        expect(list.right, lessThanOrEqualTo(window.width), reason: where);
        search.hide();
        await tester.pumpAndSettle();
      }
    }
  });

  testWidgets("a lower split pane's search lists its tabs below its field", (
    tester,
  ) async {
    final f = Fixture();
    await f.w.start();
    final research = await f.w.openApp(f.w.apps[2]);
    final room = await f.w.openApp(f.w.apps[1]);
    f.w.dropInSplit(room, research, SplitSide.bottom);
    tester.view.physicalSize = const Size(1400, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      RelayApp(
        workspace: f.w,
        saveDraft: (_) async {},
        tabSearch: TabSearch(f.w.api),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(
      find.descendant(
        of: find.byKey(ValueKey('pane-buttons-${room.id}')),
        matching: find.byTooltip('Show another tab here'),
      ),
    );
    await tester.pumpAndSettle();
    final field = tester.getRect(
      find.descendant(
        of: find.byKey(ValueKey('pane-search-${room.id}')),
        matching: find.byType(TextField),
      ),
    );
    expect(field.center.dy, greaterThan(400));
    expect(
      tester.getRect(find.byType(ListView)).top,
      greaterThan(field.bottom),
    );
    await tester.pumpWidget(const SizedBox());
  });
}
