import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/pages/page_surface.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/pages/web_page.dart';
import 'package:webview_flutter_platform_interface/webview_flutter_platform_interface.dart';

import 'support/web_platform.dart';

void main() {
  test('hosted activity follows the recording across app reloads', () async {
    TestWidgetsFlutterBinding.ensureInitialized();
    final platform = TestWebPlatform();
    WebViewPlatform.instance = platform;
    final recorder = BugRecorder()..start();
    final changes = <bool>[];
    final page = createWebPage(
      PageSpec(
        id: 'frame',
        appId: 'room',
        name: 'Room',
        sessionId: 'session',
        relayOrigin: Uri.parse('http://relay.test'),
        appView: {'native': true, 'url': 'http://app.test/view'},
      ),
      changes.add,
      appRecorder: recorder,
    );
    addTearDown(page.dispose);
    final controller = platform.controller;
    await controller.loaded.future;
    void emit(Json data) =>
        controller.emit({'version': 2, 'token': 'frame', ...data});
    emit({'type': 'relay.ready'});
    await page.ready;
    emit({'type': 'relay.ready'});
    expect(
      controller.scripts.where((s) => s.contains('"recording":true')),
      hasLength(2),
    );
    changes.clear();
    final activity = {
      'type': 'relay.activity',
      'name': 'zone.select',
      'phase': 'succeeded',
      'context': {'viewId': 'forged'},
    };
    emit({...activity, 'token': 'other'});
    emit({...activity, 'version': 1});
    emit(activity);
    expect(changes, isEmpty);
    expect(page.context, isNull);
    expect(recorder.events.single['appId'], 'room');
    emit({...activity, 'extra': 'x' * 1024});
    expect(recorder.report['refusedPageNotes'], 1);
    recorder.stop();
    expect(controller.scripts.last, contains('"recording":false'));
    emit(activity);
    expect(recorder.events, hasLength(1));
    recorder.start();
    expect(recorder.events, isEmpty);
    emit(activity);
    expect(recorder.events.single['name'], 'zone.select');
    // The background hears it too.
    recorder.keepRecent();
    expect(controller.scripts.last, contains('"recording":true'));
    emit(activity);
    expect(recorder.events.single['name'], 'zone.select');
    recorder.stop();
  });

  testWidgets(
    'app activity accepts only identifiers and shares the page budget',
    (_) async {
      final recorder = BugRecorder()..start();
      void send(Map<String, dynamic> fields) => recorder.appActivity(
        'room',
        'Room',
        {'name': 'result.load', 'phase': 'started', ...fields},
        128,
      );
      send({'name': 'hello world'});
      send({'phase': 'unknown'});
      send({
        'phase': 'failed',
        'code': ['exception'],
      });
      send({'target': 'x' * 65});
      send({'code': 'unexpected'});
      send({'target': null});
      send({'phase': 'failed', 'code': null});
      expect(recorder.refusedPageNotes, 7);
      recorder.action('keep');
      recorder.pageNote({
        'kind': 'hover',
      }, DateTime.now().millisecondsSinceEpoch);
      for (var n = 0; n < BugRecorder.maxPageNotes; n++) {
        send({});
      }
      expect(recorder.dropped, 1);
      expect(
        recorder.events.where((event) => event['kind'] == 'hover'),
        isEmpty,
      );
      expect(recorder.events.first['type'], 'action');
      recorder.stop();
    },
  );

  testWidgets(
    'a recording names each key with the modifier keys held, not in a hidden field or after stop',
    (tester) async {
      final hidden = FocusNode();
      addTearDown(hidden.dispose);
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(body: TextField(focusNode: hidden, obscureText: true)),
        ),
      );
      final recorder = BugRecorder()..start();

      await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
      await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
      await tester.sendKeyEvent(LogicalKeyboardKey.keyF);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);
      await tester.sendKeyEvent(LogicalKeyboardKey.space);
      recorder.pageNumber(1);
      hidden.requestFocus();
      await tester.pump();
      await tester.sendKeyEvent(LogicalKeyboardKey.keyA);
      recorder.pageNumber(2);
      hidden.unfocus();
      await tester.pump();
      // Keys typed to describe the bug are not noted, unless it goes on.
      recorder.stopPressed();
      recorder.pageNumber(3);
      await tester.sendKeyEvent(LogicalKeyboardKey.keyB);
      recorder.resume();
      recorder.pageNumber(4);
      await tester.sendKeyEvent(LogicalKeyboardKey.keyC);
      recorder.stop();
      await tester.sendKeyEvent(LogicalKeyboardKey.keyD);

      expect(
        [
          for (final event in recorder.events)
            if (event['type'] == 'key') event['key'],
        ],
        ['Ctrl+Shift+F', 'Space', 'Ctrl+1', 'Ctrl+4', 'C'],
      );
    },
  );

  Json request(BugRecorder recorder, String path, String reply, {int? status}) {
    recorder.exchange(
      'GET',
      path,
      null,
      status: status ?? 200,
      reply: reply,
      elapsed: Duration.zero,
    );
    return recorder.events.last;
  }

  testWidgets('the background keeps the last two minutes, and an unchanged '
      'reply again once its note has gone', (_) async {
    final recorder = BugRecorder()..keepRecent();
    addTearDown(recorder.stop);
    DateTime ago(int seconds) =>
        DateTime.now().subtract(Duration(seconds: seconds));
    expect((recorder.noting, recorder.recording), (true, false));

    recorder.add('action', {'name': 'old'}, at: ago(121));
    recorder.add('action', {'name': 'recent'}, at: ago(100));
    expect(recorder.events.map((event) => event['name']), ['recent']);
    expect(recorder.report['startedAt'], recorder.events.first['at']);
    expect(recorder.report['background'], isTrue);
    expect(recorder.dropped, 0);

    final reply = request(recorder, '/api/conversations/c', 'same');
    request(recorder, '/api/conversations/c', 'same');
    expect(recorder.events, hasLength(2));
    // As if two minutes had passed.
    reply['at'] = ago(121).toUtc().toIso8601String();
    recorder.events.insert(0, recorder.events.removeLast());
    recorder.action('later');
    request(recorder, '/api/conversations/c', 'same');
    expect(recorder.events.map((event) => event['type']), [
      'action',
      'action',
      'request',
    ]);

    // Held for a report, nothing is added or let go; then it goes on.
    recorder
      ..stopPressed()
      ..stop()
      ..action('while describing');
    expect(recorder.events.last['name'], 'stop pressed');
    recorder
      ..resume()
      ..action('on again');
    expect(recorder.events.last['name'], 'on again');
    expect(recorder.recording, isFalse);

    // Describing the bug takes longer than the window; the save then fails.
    recorder
      ..keepRecent()
      ..action('evidence')
      ..stop();
    recorder.events.first['at'] = ago(330).toUtc().toIso8601String();
    recorder.endedAt = ago(300);
    recorder
      ..resume()
      ..action('on again');
    expect(recorder.events.first['name'], 'evidence');
    // What came after ages as usual once the evidence has gone.
    recorder.events.first['at'] = ago(421).toUtc().toIso8601String();
    recorder.events.last['at'] = ago(121).toUtc().toIso8601String();
    recorder.action('later');
    expect(recorder.events.map((event) => event['name']), ['later']);
  });

  testWidgets('the background holds no typed text, nor what requests hold', (
    tester,
  ) async {
    await tester.pumpWidget(
      const MaterialApp(home: Scaffold(body: TextField(autofocus: true))),
    );
    await tester.pump();
    final recorder = BugRecorder()..keepRecent();
    addTearDown(recorder.stop);
    List<Object?> keys() => [
      for (final event in recorder.events)
        if (event['type'] == 'key') event['key'],
    ];
    await tester.sendKeyEvent(LogicalKeyboardKey.keyS);
    await tester.sendKeyEvent(LogicalKeyboardKey.space);
    await tester.sendKeyEvent(LogicalKeyboardKey.numpad7, character: '7');
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    // AltGr arrives as Ctrl and Alt.
    await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
    await tester.sendKeyDownEvent(LogicalKeyboardKey.altRight);
    await tester.sendKeyEvent(LogicalKeyboardKey.keyQ, character: '@');
    await tester.sendKeyUpEvent(LogicalKeyboardKey.altRight);
    await tester.sendKeyEvent(LogicalKeyboardKey.keyF);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);
    expect(keys(), [
      'typed 3 characters',
      'Enter',
      'typed 1 character',
      'Ctrl+F',
    ]);

    recorder.action('send message', {
      'text': RecordingOnly.typed('secret plan'),
      'context': const RecordingOnly({'selection': 'secret plan'}),
    });
    recorder.exchange(
      'POST',
      '/api/search?q=secret+plan',
      '{"text":"secret plan"}',
      status: 200,
      reply: '"secret plan"',
      elapsed: Duration.zero,
    );
    recorder.exchange(
      'GET',
      '/api/search?q=secret+plan',
      null,
      failure: 'Offline, uri=http://relay.test/api/search?q=secret+plan',
      elapsed: Duration.zero,
    );
    expect('${recorder.report}', isNot(contains('secret')));
    expect(recorder.events[4]['text'], 'typed 11 characters');
    expect(recorder.events[5]['path'], '/api/search');
    expect(recorder.events[5]['replySize'], 13);
    // Two searches with equal answers are two notes.
    final searches = recorder.events.length;
    request(recorder, '/api/search?q=one', '[]');
    request(recorder, '/api/search?q=two', '[]');
    expect(recorder.events, hasLength(searches + 2));
    // Why a request was refused stays.
    expect(
      request(recorder, '/api/a', '{"error":"No"}', status: 400)['reply'],
      {'error': 'No'},
    );

    recorder.start();
    recorder.action('send message', {'text': RecordingOnly.typed('all of it')});
    expect(recorder.events.single['text'], 'all of it');
  });

  testWidgets('the background has a fixed limit and nothing of a recording', (
    _,
  ) async {
    final recorder = BugRecorder()..start();
    addTearDown(recorder.stop);
    recorder.action('recorded');
    final recorded = DateTime.now().millisecondsSinceEpoch;
    recorder.picture('tab', Uint8List(1), {}, at: DateTime.now());
    recorder
      ..stop()
      ..keepRecent();
    // The recording's page trace sends its last notes as it stops.
    recorder.pageNote({'kind': 'key', 'key': 'S'}, recorded - 1);
    expect((recorder.events.length, recorder.pictures), (0, 0));

    recorder.action('huge', {
      'rows': [for (var i = 0; i < 5000; i++) 'row'],
    });
    expect(recorder.events.single['name'], 'huge');
    expect(recorder.events.single['rows'], isNull);
    final path = '/api/${'x' * 5000}';
    expect(
      request(recorder, path, '{"error":"${'x' * 9000}"}', status: 500),
      containsPair('status', 500),
    );
    // A page at a very long address keeps its picture's number.
    recorder.picture('long', Uint8List(99), {
      'url': 'https://site.example/${'x' * 5000}',
    }, at: DateTime.now());
    expect(recorder.events.last['picture'], 1);
    for (var i = 1; i <= BugRecorder.maxPictures + 5; i++) {
      recorder.picture('tab', Uint8List(i), {}, at: DateTime.now());
    }
    expect(recorder.pictures, BugRecorder.maxPictures);
    expect(
      recorder.events.firstWhere((e) => e['type'] == 'picture')['picture'],
      7,
      reason: 'the oldest went',
    );
    for (var i = 0; i < BugRecorder.maxEvents; i++) {
      recorder.action('click');
    }
    expect(recorder.events, hasLength(BugRecorder.maxEvents));
  });
}
