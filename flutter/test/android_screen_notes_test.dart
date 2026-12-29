import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:relay_flutter/android_screen_notes.dart';
import 'package:relay_flutter/relay_api.dart';

void main() {
  final messenger =
      TestWidgetsFlutterBinding.ensureInitialized().defaultBinaryMessenger;

  Future<void> note(Map<String, Object?> note) =>
      messenger.handlePlatformMessage(
        'app.relay/screen-notes',
        const StandardMethodCodec().encodeMethodCall(MethodCall('note', note)),
        null,
      );

  test("a note heard late stands at the phone's own time", () async {
    final recorder = BugRecorder();
    noteScreenOnAndroid(recorder);
    recorder.keepRecent();
    final now = DateTime.now();
    recorder.action('after the return');
    await note({
      'at': now.subtract(const Duration(seconds: 3)).millisecondsSinceEpoch,
      'name': 'surface destroyed',
    });

    expect(recorder.events.map((event) => event['name']), [
      'surface destroyed',
      'after the return',
    ]);
    expect(recorder.events.first['type'], 'screen');

    // A page that has closed has no title any more, and its number says
    // nothing in a report.
    await note({
      'at': now.millisecondsSinceEpoch,
      'name': 'page hidden',
      'view': 7,
    });
    final hidden = recorder.events.singleWhere(
      (event) => event['name'] == 'page hidden',
    );
    expect(hidden.keys, ['at', 'type', 'name']);
  });

  test('a report gets the versions and how pages are drawn', () async {
    PackageInfo.setMockInitialValues(
      appName: 'Relay',
      packageName: 'relay',
      version: '1.2.3',
      buildNumber: '4',
      buildSignature: '',
    );
    messenger.setMockMethodCallHandler(
      const MethodChannel('app.relay/browser'),
      (call) async => call.method == 'screenState'
          ? {'android': '16', 'graphicsMb': 210}
          : null,
    );
    messenger.setMockMethodCallHandler(
      SystemChannels.platform_views_2,
      (call) async => false,
    );

    expect(await androidScreenState(), {
      'relay': '1.2.3+4',
      'android': '16',
      'graphicsMb': 210,
      'nativeLayers': false,
    });

    messenger.setMockMethodCallHandler(
      const MethodChannel('app.relay/browser'),
      (call) => throw PlatformException(code: 'gone'),
    );
    expect(await androidScreenState(), isNull);
  });

  testWidgets('a phone that never answers does not hold up the report', (
    tester,
  ) async {
    messenger.setMockMethodCallHandler(
      const MethodChannel('app.relay/browser'),
      (call) => Completer<Object?>().future,
    );
    Object? answer = 'waiting';
    unawaited(androidScreenState().then((state) => answer = state));

    await tester.pump(const Duration(seconds: 2));
    expect(answer, 'waiting');
    await tester.pump(const Duration(seconds: 2));
    expect(answer, isNull);
  });
}
