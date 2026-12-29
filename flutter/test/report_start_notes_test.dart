import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:relay_flutter/relay_api.dart';

void main() {
  test('notes that could not be sent go with the next one, in order', () async {
    final sent = <List<Object?>>[];
    var offline = true;
    Completer<void>? hold;
    final api = RelayApi(
      Uri.parse('https://relay.test'),
      client: MockClient((request) async {
        final notes = jsonDecode(request.body)['notes'] as List;
        sent.add([for (final note in notes) note['step']]);
        await hold?.future;
        if (offline) throw http.ClientException('Offline');
        return http.Response('', 204);
      }),
    );
    addTearDown(api.close);
    api.noteReportStart({'step': 'a'});
    await pumpEventQueue();
    expect(sent, [
      ['a'],
    ]);

    // The last note of a dialog often comes while an earlier one is failing.
    hold = Completer();
    api
      ..noteReportStart({'step': 'b'})
      ..noteReportStart({'step': 'c'});
    await pumpEventQueue();
    hold.complete();
    await pumpEventQueue();
    expect(sent.skip(1), [
      ['a', 'b'],
      ['a', 'b', 'c'],
    ]);

    offline = false;
    api.noteReportStart({'step': 'd'});
    await pumpEventQueue();
    api.noteReportStart({'step': 'e'});
    await pumpEventQueue();
    expect(sent.skip(3), [
      ['a', 'b', 'c', 'd'],
      ['e'],
    ]);
  });
}
