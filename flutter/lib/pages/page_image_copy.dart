// Desktop only. The agent's browser.copyImage: an image of the page in a
// Browser tab, copied for the chat (the file) and for the model (a PNG).
import 'dart:convert';
import 'dart:math';

import 'package:flutter/services.dart';

import 'browser_route.dart';
import 'model_png.dart';
import '../relay_records.dart';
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
  final (:png, :width, :height) = await modelPng(file);
  return {
    'name': _name(url),
    'width': width,
    'height': height,
    'file': base64Encode(file),
    'png': base64Encode(png),
  };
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
