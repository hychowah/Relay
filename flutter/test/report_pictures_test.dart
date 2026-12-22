import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/bug_reports.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/report_pictures.dart';

import 'support/fake_page.dart';
import 'support/fixture.dart';

void main() {
  Uint8List jpeg(int value) => Uint8List.fromList([value]);

  testWidgets('a recording pictures the shown pages as they change, until '
      'Stop', (tester) async {
    final f = Fixture();
    addTearDown(f.w.dispose);
    await f.w.start();
    ReportPictures(f.w);
    final browser = await f.w.openApp(f.w.apps[0]);
    final site = browser.page! as FakePage;
    var shown = 0;
    void change({bool password = false}) =>
        site.picture = (jpeg: jpeg(++shown), password: password);
    final recorder = f.w.recorder;
    List<Object?> tabs() => [
      for (final event in recorder.events)
        if (event['type'] == 'picture') event['tab'],
    ];
    Future<void> settle() => tester.pump(const Duration(seconds: 1));
    change();
    await settle();
    expect(site.previews, 0, reason: 'no picture without a recording');

    recorder.start();
    recorder.focus('browser', browser.id, phase: 'start');
    await tester.pump();
    expect(tabs(), ['Browser']);

    // An app that opens slowly is pictured once it is there.
    final view = f.holdView = Completer();
    final opening = f.w.openApp(f.w.apps[1]);
    await settle();
    await settle();
    expect(tabs(), ['Browser']);
    view.complete();
    final room = await opening;
    (room.page! as FakePage).picture = (jpeg: jpeg(100), password: false);
    await settle();
    expect(tabs(), ['Browser', 'Room layout']);

    change();
    f.w.select(browser);
    await settle();
    expect(tabs(), ['Browser', 'Room layout', 'Browser']);

    // Each of these asks for a picture; one that shows nothing new is left
    // out, as is one with a password field.
    for (final ask in [
      () => recorder.add('error', {'message': 'Offline'}),
      () => recorder.pageNote({'kind': 'load waiting'}),
      () => recorder.pageNote({'kind': 'load finished'}),
      () => recorder.pageNote({'kind': 'load failed'}),
    ]) {
      final before = tabs().length;
      ask();
      await settle();
      expect(tabs(), hasLength(before));
      change(password: true);
      ask();
      await settle();
      expect(tabs(), hasLength(before));
      change();
      ask();
      ask();
      await settle();
      expect(tabs(), hasLength(before + 1));
    }

    // Nothing is pictured under chat, nor while the user describes the bug.
    change();
    f.w.pageShown = false;
    recorder.add('error', {'message': 'Offline'});
    await settle();
    expect(tabs(), hasLength(7));
    f.w.pageShown = true;
    recorder.stopPressed();
    recorder.add('error', {'message': 'Offline'});
    await settle();
    expect(tabs(), hasLength(7));

    await saveBugReport(f.w, 'Wrong tab');
    final pictures = f.bugReport!['pictures'] as Map;
    expect(pictures.keys, [for (var i = 1; i <= 7; i++) '$i']);
    expect(pictures['2'], base64Encode([100]));
  });

  test('a recording keeps its first picture and its newest', () {
    TestWidgetsFlutterBinding.ensureInitialized();
    final recorder = BugRecorder()..start();
    addTearDown(recorder.stop);
    for (var i = 1; i <= 30; i++) {
      recorder.picture('tab', jpeg(i), {}, at: DateTime.now());
    }
    final kept = [1, for (var i = 12; i <= 30; i++) i];
    expect(kept, hasLength(BugRecorder.maxPictures));
    expect(recorder.events.map((event) => event['picture']), kept);
    expect((recorder.report['pictures'] as Map).keys, kept.map((i) => '$i'));

    // A tab whose picture went is pictured again, though it looks the same.
    recorder.picture('tab', jpeg(30), {}, at: DateTime.now());
    expect(recorder.events.last['picture'], 30);
    recorder.start();
    recorder.picture('still', jpeg(0), {}, at: DateTime.now());
    recorder.picture('other', jpeg(0), {}, at: DateTime.now());
    for (var i = 1; i <= 19; i++) {
      recorder.picture('tab', jpeg(i), {}, at: DateTime.now());
    }
    recorder.picture('other', jpeg(0), {'tab': 'Other'}, at: DateTime.now());
    expect(recorder.events.last['tab'], 'Other');

    // A long recording lets other events go before a picture's.
    for (var i = 0; i < BugRecorder.maxEvents; i++) {
      recorder.action('click');
    }
    expect(recorder.events, hasLength(BugRecorder.maxEvents));
    expect(
      recorder.events.where((event) => event['type'] == 'picture'),
      hasLength(recorder.pictures),
    );
  });
}
