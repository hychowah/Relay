// Desktop only. The agent's browser.copyImage: an image of the page in a
// Browser tab, copied for the chat (the file) and for the model (a PNG).
import 'dart:convert';
import 'dart:math';
import 'dart:ui' as ui;

import 'package:flutter/services.dart';

import 'browser_route.dart';
import 'relay_records.dart';
import 'tab_fetch.dart';

/// Runs in the page the script that [script] makes from a reply id, and
/// waits up to [within] for the answer it posts. A page's `{error}` throws a
/// StateError, and so does no answer in time, saying [late].
typedef PageAsk = Future<Json> Function(
  String Function(String reply) script,
  Duration within,
  String late,
);

String? _script;

/// assets/page_images.js, which lists a page's images and copies one.
Future<String> pageImagesScript() async =>
    _script ??= await rootBundle.loadString('assets/page_images.js');

/// The largest file Relay copies.
const largestCopy = 10 * 1024 * 1024;

// The model's limit for one PNG, as server/integrations/operation-image.ts
// checks it.
const _modelBytes = 2 * 1024 * 1024;
const _modelSide = 2048;
// A file that claims more pixels than this is refused before decoding: the
// codec decodes at full size first, so a small file could claim gigabytes.
const _mostPixels = 50 * 1000 * 1000;

/// Copies image [id] of a page on [route]: from the page itself, or for
/// another site's image without CORS, through [fetch] once the route's
/// address rule allows its address. Refuses a page that has a password
/// field, or when [hasPassword] cannot tell. Every refusal is a StateError
/// whose message is written for the agent. The answer is the reply that
/// server/browser.ts reads: the `name`, `width` and `height`, the `file` the
/// page gave and the `png` the model sees, both in base64.
Future<Json> copyPageImage(
  String id, {
  required PageAsk ask,
  required TabFetch fetch,
  required BrowserRoute route,
  required Future<bool> Function() hasPassword,
}) async {
  bool password;
  try {
    password = await hasPassword();
  } catch (_) {
    password = true;
  }
  if (password) {
    throw StateError(
      'Relay does not copy images from a page with a password field.',
    );
  }
  final script = await pageImagesScript();
  // page_images.js answers {base64, url}, {base64, url, drawn: true} when it
  // drew the image, or {fetch: url} for an image only Relay can fetch.
  final answer = await ask(
    (reply) =>
        '($script)("copy", '
        '${jsonEncode({'id': id, 'reply': reply, 'largest': largestCopy})})',
    const Duration(seconds: 10),
    'The page did not answer in time.',
  );
  final Uint8List file;
  final String url;
  if (answer['base64'] case final String base64) {
    file = base64Decode(base64);
    url = answer['url'] as String? ?? '';
  } else {
    url = answer['fetch'] as String;
    if (!await pageAllowed(url, route)) {
      throw StateError('Relay does not copy an image from $url.');
    }
    file =
        await fetch(
          Uri.parse(url),
          largest: largestCopy,
          followRedirects: false,
        ) ??
        (throw StateError(
          'The site did not give Relay the image; reload the page and try again.',
        ));
  }
  final (:png, :width, :height) = await _modelPng(file);
  return {
    'name': _name(url),
    'width': width,
    'height': height,
    'file': base64Encode(file),
    'png': base64Encode(png),
  };
}

/// [file] as a PNG within the model's limit, with the file's own size.
Future<({Uint8List png, int width, int height})> _modelPng(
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

/// The last part of [url]'s path without its extension, as a file name;
/// `image` when there is none, as for a data: or blob: address.
String _name(String url) {
  final uri = Uri.tryParse(url);
  final last = uri != null && (uri.isScheme('http') || uri.isScheme('https'))
      ? uri.pathSegments.where((part) => part.isNotEmpty).lastOrNull ?? ''
      : '';
  final name = last
      .replaceFirst(RegExp(r'\.[^.]*$'), '')
      .replaceAll(RegExp(r'[^\w\- ]+'), '-')
      .replaceAll(RegExp(r'-{2,}'), '-')
      .trim();
  return name.isEmpty ? 'image' : name.substring(0, min(name.length, 80));
}
