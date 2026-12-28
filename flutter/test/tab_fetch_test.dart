import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/pages/tab_fetch.dart';

// A 1-pixel PNG.
final _png = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('a fetch given a proxy asks only the proxy, naming the site, within its limit', () async {
    // The test binding answers every HttpClient with 400; this one is real.
    await HttpOverrides.runWithHttpOverrides(() async {
      final proxy = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
      final asked = <String>[];
      proxy.listen((socket) {
        socket.first.then((data) {
          final line = latin1.decode(data).split('\r\n').first;
          asked.add(line);
          socket.add(
            line.contains('/moved')
                ? latin1.encode(
                    'HTTP/1.1 302 Found\r\nLocation: http://icons.invalid/a.png'
                    '\r\nContent-Length: 0\r\nConnection: close\r\n\r\n',
                  )
                : line.startsWith('GET')
                ? [
                    ...latin1.encode(
                      'HTTP/1.1 200 OK\r\nContent-Length: ${_png.length}\r\n'
                      'Connection: close\r\n\r\n',
                    ),
                    ..._png,
                  ]
                : latin1.encode('HTTP/1.1 403 Forbidden\r\n\r\n'),
          );
          return socket.close();
        });
      });
      final via = Uri.parse('http://127.0.0.1:${proxy.port}');
      try {
        final plain = Uri.parse('http://icons.invalid/a.png');
        expect(await fetchDirectly(plain, largest: 1024, proxy: via), _png);
        expect(
          await fetchDirectly(plain, largest: _png.length - 1, proxy: via),
          isNull,
          reason: 'A file over the limit is refused',
        );
        final secure = Uri.parse('https://icons.invalid/b.png');
        expect(await fetchDirectly(secure, largest: 1024, proxy: via), isNull);
        expect(asked, [
          'GET http://icons.invalid/a.png HTTP/1.1',
          'GET http://icons.invalid/a.png HTTP/1.1',
          'CONNECT icons.invalid:443 HTTP/1.1',
        ]);

        asked.clear();
        final moved = Uri.parse('http://icons.invalid/moved.png');
        expect(await fetchDirectly(moved, largest: 1024, proxy: via), _png);
        expect(
          await fetchDirectly(
            moved,
            largest: 1024,
            proxy: via,
            followRedirects: false,
          ),
          isNull,
        );
        expect(asked, [
          'GET http://icons.invalid/moved.png HTTP/1.1',
          'GET http://icons.invalid/a.png HTTP/1.1',
          'GET http://icons.invalid/moved.png HTTP/1.1',
        ], reason: 'Without redirects the fetch stops at the first answer');
      } finally {
        await proxy.close();
      }
    }, _RealHttp());
  });
}

class _RealHttp extends HttpOverrides {}
