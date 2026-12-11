import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/page_surface.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/web_page.dart';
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
}
