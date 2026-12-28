import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/pages/browser_route.dart';
import 'package:relay_flutter/pages/page_image_copy.dart';
import 'package:relay_flutter/relay_records.dart';

/// A PNG of [width] × [height] random pixels, which hardly compresses.
Future<Uint8List> _noise(int width, int height) async {
  final random = Random(7);
  final pixels = Uint8List(width * height * 4);
  for (var i = 0; i < pixels.length; i++) {
    pixels[i] = i % 4 == 3 ? 255 : random.nextInt(256);
  }
  final buffer = await ui.ImmutableBuffer.fromUint8List(pixels);
  final descriptor = ui.ImageDescriptor.raw(
    buffer,
    width: width,
    height: height,
    pixelFormat: ui.PixelFormat.rgba8888,
  );
  final codec = await descriptor.instantiateCodec();
  final image = (await codec.getNextFrame()).image;
  final png = await image.toByteData(format: ui.ImageByteFormat.png);
  image.dispose();
  codec.dispose();
  descriptor.dispose();
  buffer.dispose();
  return png!.buffer.asUint8List();
}

(int, int) _size(Uint8List png) {
  final bytes = ByteData.sublistView(png);
  return (bytes.getUint32(16), bytes.getUint32(20));
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late Uint8List small;
  setUpAll(() async => small = await _noise(60, 40));

  Future<Json> copy(
    Json answer, {
    Future<bool> Function()? hasPassword,
    BrowserRoute route = BrowserRoute.vpn,
    Uint8List? fetched,
    List<String>? asked,
  }) => copyPageImage(
    'image-1',
    ask: (script, within, late) async {
      expect(
        script('7'),
        endsWith('("copy", {"id":"image-1","reply":"7","largest":10485760})'),
      );
      return answer;
    },
    fetch: (url, {required largest, followRedirects = true}) async {
      asked?.add('$url $largest $followRedirects');
      return fetched;
    },
    route: route,
    hasPassword: hasPassword ?? () async => false,
  );
  Uint8List bytes(Json copied, String key) =>
      base64Decode(copied[key] as String);

  test('copies the page\'s own file, with a PNG for the model and a name from its address', () async {
    final copied = await copy({
      'base64': base64Encode(small),
      'url': 'https://chat.test/files/My%20Plan.final.png?sig=1',
    });
    expect(bytes(copied, 'file'), small);
    expect(copied['name'], 'My Plan-final');
    expect((copied['width'], copied['height']), (60, 40));
    expect(_size(bytes(copied, 'png')), (60, 40));
    final drawn = await copy({
      'base64': base64Encode(small),
      'url': 'blob:https://chat.test/1',
      'drawn': true,
    });
    expect(drawn['name'], 'image');
  });

  test(
    'refuses a page with a password field, and one it cannot check',
    () async {
      for (final hasPassword in [
        () async => true,
        () async => throw StateError('gone'),
      ]) {
        await expectLater(
          copy({
            'base64': base64Encode(small),
            'url': '',
          }, hasPassword: hasPassword),
          throwsA(
            isA<StateError>().having(
              (e) => e.message,
              'message',
              contains('password field'),
            ),
          ),
        );
      }
    },
  );

  test(
    'fetches another site\'s image itself only where the tab\'s route allows',
    () async {
      final asked = <String>[];
      final copied = await copy(
        {'fetch': 'https://cdn.test/a/photo.jpg'},
        fetched: small,
        asked: asked,
      );
      expect(bytes(copied, 'file'), small);
      expect(copied['name'], 'photo');
      expect(asked, [
        'https://cdn.test/a/photo.jpg ${10 * 1024 * 1024} false',
      ], reason: 'A redirect would lead past the address rule');

      asked.clear();
      await expectLater(
        copy(
          {'fetch': 'http://10.0.0.1/photo.jpg'},
          fetched: small,
          asked: asked,
        ),
        throwsA(isA<StateError>()),
      );
      expect(asked, isEmpty, reason: 'A private address is never fetched');
      await expectLater(
        copy({'fetch': 'https://cdn.test/expired.jpg'}),
        throwsA(
          isA<StateError>().having(
            (e) => e.message,
            'message',
            contains('reload the page'),
          ),
        ),
      );
    },
  );

  test('shrinks an image over the model\'s limits and refuses what it cannot decode', () async {
    // Each input is small in memory but over one limit: a thin strip is past
    // the side limit, and a block of noise is past the byte limit.
    for (final (width, height, overBytes) in [
      (2100, 42, false),
      (1000, 800, true),
    ]) {
      final large = await _noise(width, height);
      expect(large.length > 2 * 1024 * 1024, overBytes);
      final copied = await copy({
        'base64': base64Encode(large),
        'url': 'https://chat.test/big.png',
      });
      expect(
        bytes(copied, 'file'),
        large,
        reason: 'The chat keeps the whole file',
      );
      final png = bytes(copied, 'png');
      final (pngWidth, pngHeight) = _size(png);
      expect(pngWidth * pngHeight, lessThan(width * height));
      expect(max(pngWidth, pngHeight), lessThanOrEqualTo(2048));
      expect(
        pngWidth / pngHeight,
        closeTo(width / height, 0.02 * width / height),
      );
      expect(png.length, lessThanOrEqualTo(2 * 1024 * 1024));
      expect((copied['width'], copied['height']), (width, height));
    }

    await expectLater(
      copy({
        'base64': base64Encode(utf8.encode('<svg/>')),
        'url': 'https://chat.test/a.svg',
      }),
      throwsA(
        isA<StateError>().having(
          (e) => e.message,
          'message',
          'Relay copies PNG, JPEG, GIF and WebP images.',
        ),
      ),
    );
  });
}
