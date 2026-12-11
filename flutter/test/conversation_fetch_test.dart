import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:relay_flutter/relay_api.dart';

void main() {
  test('an unchanged conversation is fetched again only as a 304', () async {
    final sent = <String, String?>{};
    var etag = '"one"', text = 'first', status = 200;
    final api = RelayApi(
      Uri.parse('http://localhost:3250'),
      client: MockClient((request) async {
        sent[request.url.path] = request.headers['If-None-Match'];
        return http.Response(
          status == 304 ? '' : text,
          status,
          headers: {'etag': etag},
        );
      }),
    );
    const path = '/api/conversations/a';

    expect(await api.conversationText('a'), 'first');
    expect(sent[path], isNull, reason: 'no validator on the first fetch');

    status = 304;
    expect(await api.conversationText('a'), 'first');
    expect(sent[path], '"one"');

    status = 200;
    etag = '"two"';
    text = 'second';
    expect(await api.conversationText('a'), 'second');
    status = 304;
    expect(await api.conversationText('a'), 'second');
    expect(sent[path], '"two"');

    status = 200;
    text = 'other';
    expect(await api.conversationText('b'), 'other');
    expect(sent['/api/conversations/b'], isNull);

    status = 404;
    text = '{"error":"Conversation not found."}';
    await expectLater(
      api.conversationText('b'),
      throwsA(isA<RelayApiException>().having((e) => e.status, 'status', 404)),
    );
  });
}
