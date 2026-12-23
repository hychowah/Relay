import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:relay_flutter/android_crash_reports.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:shared_preferences/shared_preferences.dart';

List<int> varint(int value) => [
  for (; value > 0x7f; value >>= 7) value & 0x7f | 0x80,
  value,
];
List<int> number(int field, int value) => [
  ...varint(field << 3),
  ...varint(value),
];
List<int> bytes(int field, List<int> value) => [
  ...varint(field << 3 | 2),
  ...varint(value.length),
  ...value,
];
List<int> text(int field, String value) => bytes(field, utf8.encode(value));

List<int> thread(int id, String name, String function) => bytes(16, [
  ...number(1, id),
  ...bytes(2, [
    ...number(1, id),
    ...text(2, name),
    ...bytes(4, [
      ...number(1, 0xabc),
      ...text(4, function),
      ...number(5, 12),
      ...text(6, 'libwebviewchromium.so'),
    ]),
    ...bytes(5, text(1, 'private memory')),
  ]),
]);

final tombstone = Uint8List.fromList([
  ...number(5, 100),
  ...number(6, 102),
  ...bytes(10, [...number(1, 5), ...text(2, 'SIGTRAP')]),
  ...text(14, "Render process's crash wasn't handled"),
  ...thread(100, 'main', 'loop'),
  ...thread(102, 'CrBrowserMain', 'Crash'),
  ...text(18, 'private log line'),
]);

Map<String, Object?> end(
  int at,
  int reason, {
  bool app = true,
  int importance = 100,
  String? description,
  Uint8List? trace,
}) => {
  'at': at,
  'process': app ? 'app.relay' : 'webview:sandboxed_process0',
  'app': app,
  'reason': reason,
  'status': 0,
  'description': description,
  'importance': importance,
  'pssKb': 1,
  'rssKb': 2,
  'trace': trace,
};

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  var ends = <Map<String, Object?>>[];
  var asked = <Object?>[];
  var sent = <Json>[];
  var offline = false;
  late SharedPreferences prefs;

  setUp(() async {
    asked = [];
    sent = [];
    offline = false;
    SharedPreferences.setMockInitialValues({});
    prefs = await SharedPreferences.getInstance();
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(const MethodChannel('app.relay/browser'), (
          call,
        ) async {
          final after = (call.arguments as Map)['after'] as int;
          asked.add(after);
          return [
            for (final end in ends)
              if (end['at'] as int > after) end,
          ];
        });
  });

  Future<void> start() => reportCrashesOnAndroid(
    RelayApi(
      Uri.parse('http://relay.test'),
      client: MockClient((request) async {
        if (offline) throw http.ClientException('offline');
        sent.add(jsonDecode(request.body) as Json);
        return http.Response('{"id":"report","file":"report.json"}', 201);
      }),
    ),
    prefs,
    deviceId: 'phone',
    workspace: {'active': 'design'},
  );

  test('a crash is reported once, with the page process that ended', () async {
    ends = [
      end(60500, 13, app: false), // Ended because Relay did.
      end(60000, 5, trace: tombstone),
      end(59000, 5, app: false),
      end(20000, 3, app: false),
    ];
    offline = true;
    await start();
    expect(sent, isEmpty);
    offline = false;
    await start();
    await start();
    expect(asked, [0, 0, 60000]);
    final report = sent.single;
    expect(
      report['description'],
      "Relay crashed in native code: Render process's crash wasn't handled",
    );
    expect(report['workspace'], {'active': 'design'});
    final [page, crash] = (report['events'] as List).cast<Json>();
    expect(page['message'], "A web page's process ended");
    expect(crash['signal'], 'SIGTRAP');
    expect(crash['thread'], 'CrBrowserMain');
    expect(crash['trace'], ['00000abc libwebviewchromium.so Crash+12']);
    expect(jsonEncode(report), isNot(contains('private')));
  });

  test('ordinary ends are not crashes', () async {
    ends = [
      end(1000, 10), // Closed by the user.
      end(2000, 3, importance: 400), // Memory freed in the background.
      end(3000, 5, app: false), // A page's process Relay outlived.
    ];
    await start();
    expect(sent, isEmpty);
    ends = [end(4000, 3), end(5000, 6, trace: utf8.encode('main\n at x'))];
    await start();
    final report = sent.single;
    expect(
      report['description'],
      'Relay stopped responding (2 crashes since last report)',
    );
    expect((report['events'] as List).last['trace'], ['main', ' at x']);
  });

  test('an unreadable trace still leaves a report', () async {
    ends = [
      end(1000, 5, description: 'crash', trace: Uint8List.fromList([7, 7])),
    ];
    await start();
    expect(sent.single['description'], 'Relay crashed in native code: crash');
    // Its bytes hold memory contents.
    expect(
      (sent.single['events'] as List).single,
      isNot(containsPair('trace', anything)),
    );
  });
}
