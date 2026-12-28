import 'dart:math';
import 'dart:typed_data';
import 'dart:ui' as ui;

// The model's limit for one PNG, as server/integrations/operation-image.ts
// checks it.
const _modelBytes = 2 * 1024 * 1024;
const _modelSide = 2048;
// A file that claims more pixels than this is refused before decoding: the
// codec decodes at full size first, so a small file could claim gigabytes.
const _mostPixels = 50 * 1000 * 1000;

/// [file] as a PNG within the model's limit, with the file's own size.
Future<({Uint8List png, int width, int height})> modelPng(
  Uint8List file,
) async {
  const unreadable = 'Relay copies PNG, JPEG, GIF and WebP images.';
  final buffer = await ui.ImmutableBuffer.fromUint8List(file);
  final ui.ImageDescriptor descriptor;
  try {
    descriptor = await ui.ImageDescriptor.encoded(buffer);
  } catch (_) {
    throw StateError(unreadable);
  } finally {
    buffer.dispose();
  }
  try {
    final (width, height) = (descriptor.width, descriptor.height);
    if (width * height > _mostPixels) {
      throw StateError('The image is too large to copy.');
    }
    var scale = min(1.0, _modelSide / max(width, height));
    for (var tries = 0; tries < 4; tries++) {
      final codec = await descriptor.instantiateCodec(
        targetWidth: max(1, (width * scale).round()),
        targetHeight: max(1, (height * scale).round()),
      );
      final ui.Image image;
      try {
        image = (await codec.getNextFrame()).image;
      } catch (_) {
        throw StateError(unreadable);
      } finally {
        codec.dispose();
      }
      final data = await image.toByteData(format: ui.ImageByteFormat.png);
      image.dispose();
      final png = data!.buffer.asUint8List();
      if (png.length <= _modelBytes) {
        return (png: png, width: width, height: height);
      }
      scale *= sqrt(_modelBytes / png.length) * 0.95;
    }
    throw StateError('Relay could not make the image small enough to view.');
  } finally {
    descriptor.dispose();
  }
}
