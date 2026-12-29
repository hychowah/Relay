// Android only. A Browser tab's downloads, from BrowserDownloads.kt.
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_android/webview_flutter_android.dart';

import '../relay_records.dart';
import 'browser_route.dart';
import 'page_script.dart';

const _browserChannel = MethodChannel('app.relay/browser');

/// Keep the plugin from reopening app or report attachments as Browser
/// links. Setting a navigation delegate installs the plugin's listener, so
/// call this afterwards.
Future<void> ignoreDownloadsOnAndroid(WebViewController controller) =>
    _browserChannel.invokeMethod<void>('ignoreDownloads', {
      'view':
          (controller.platform as AndroidWebViewController).webViewIdentifier,
    });

/// Android's guess can lose the name when Content-Disposition has more
/// parameters after filename. Prefer the site's UTF-8 name, then its plain
/// name, then the one its download [link] gives, before falling back to
/// Android's guess from the URL and MIME type.
String androidDownloadName(Map event, [String? link]) {
  final guess = link == null || link.trim().isEmpty
      ? event['name'] as String
      : link;
  final header = event['disposition'] as String?;
  if (header == null) return guess;
  final Map<String, String?> parameters;
  try {
    parameters = HeaderValue.parse(header, preserveBackslash: true).parameters;
  } on HttpException {
    return guess;
  }
  final extended = parameters['filename*']?.split("'");
  if (extended case [final charset, _, final encoded]
      when charset.toLowerCase() == 'utf-8' && encoded.isNotEmpty) {
    try {
      return Uri.decodeComponent(encoded);
    } catch (_) {
      // Malformed escapes or invalid UTF-8 leave the plain name usable.
    }
  }
  final name = parameters['filename'];
  return name == null || name.trim().isEmpty ? guess : name;
}

bool _isJson(String? mime) =>
    mime == 'application/json' || (mime?.endsWith('+json') ?? false);

const _pageWait = Duration(seconds: 30);
const _pageLate = 'The page did not answer about its download.';

String _pageCall(String method, List<Object?> arguments) =>
    'window[Symbol.for("relay.downloads")].$method'
    '(${arguments.map(jsonEncode).join(',')})';

/// What the tab's page says about the link that started the download of
/// [url] (`take` in assets/page_downloads.js); null when it started none.
Future<Json?> takePageDownload(String url, PageAsk ask) async {
  try {
    final link = await ask(
      (reply) => _pageCall('take', [reply, url]),
      _pageWait,
      _pageLate,
    );
    return link.isEmpty ? null : link;
  } catch (_) {
    return null;
  }
}

/// Saves the file the page made itself, a blob: address, from the page:
/// nothing else can read it. The tab must stay open until then. Answers as
/// [downloadOnAndroid].
Future<String?> savePageFileOnAndroid(
  Json? link,
  String name,
  String? mime,
  PageAsk ask,
) async {
  // One message to Relay holds one piece.
  const piece = 1024 * 1024;
  final size = link?['size'] as int?;
  if (size == null) return null;
  return _publish(name, mime, (file) async {
    final out = await file.open(mode: FileMode.writeOnly);
    try {
      for (var start = 0; start < size; start += piece) {
        final end = min(start + piece, size);
        final part = await ask(
          (reply) => _pageCall('read', [reply, link!['file'], start, end]),
          _pageWait,
          _pageLate,
        );
        await out.writeFrom(base64Decode(part['base64'] as String));
      }
    } finally {
      await out.close();
    }
  });
}

/// Android publishes the finished file that [write] fills and returns its
/// actual name in Downloads; null if either failed.
Future<String?> _publish(
  String name,
  String? mime,
  Future<void> Function(File file) write,
) async {
  Directory? scratch;
  try {
    scratch = await Directory.systemTemp.createTemp('relay-download-');
    final file = File('${scratch.path}/file');
    await write(file);
    return await _browserChannel.invokeMethod<String>('publishDownload', {
      'path': file.path,
      'name': name,
      'mime': mime,
    });
  } catch (_) {
    return null;
  } finally {
    try {
      await scratch?.delete(recursive: true);
    } on FileSystemException {
      // Android can reclaim the cache even if the download succeeded.
    }
  }
}

/// WebView gives the final address and headers, without the response body.
/// Repeat that GET on the tab's route. Never follow another redirect with
/// the site's cookies. Returns the file's actual name in Downloads, or null
/// if the download failed.
Future<String?> downloadOnAndroid(
  Map event,
  String name,
  BrowserRoute route,
  Uri backend,
) async {
  final url = event['url'] as String;
  if (url == 'about:blank' || !await pageAllowed(url, route)) return null;
  const wait = Duration(seconds: 30);
  final client = HttpClient()..connectionTimeout = wait;
  if (route == BrowserRoute.vpn) {
    client.findProxy = (_) => 'PROXY ${backend.host}:${backend.port}';
  }
  try {
    final request = await client.getUrl(Uri.parse(url)).timeout(wait);
    request.followRedirects = false;
    if (event['agent'] case final String agent) {
      request.headers.set(HttpHeaders.userAgentHeader, agent);
    }
    if (event['cookie'] case final String cookie) {
      request.headers.set(HttpHeaders.cookieHeader, cookie);
    }
    final response = await request.close().timeout(wait);
    if (response.statusCode != HttpStatus.ok) return null;
    // A single-use link can return a sign-in page or JSON error with
    // status 200. A site can also serve HTML or JSON as the file itself.
    final original = (event['mime'] as String?)
        ?.split(';')
        .first
        .trim()
        .toLowerCase();
    final received = response.headers.contentType?.mimeType;
    if ((received == 'text/html' && original != 'text/html') ||
        (_isJson(received) && !_isJson(original))) {
      return null;
    }
    return await _publish(
      name,
      event['mime'],
      (file) => response.timeout(wait).pipe(file.openWrite()),
    );
  } catch (_) {
    return null;
  } finally {
    client.close(force: true);
  }
}
