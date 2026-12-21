import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'browser_transcript.dart';
import 'page_surface.dart';
import 'relay_api.dart';

const _requests = {'read', 'transcript', 'form', 'fill', 'copyImage'};
// The largest reply, the same in server/browser.ts: it fits a copied image's
// 10 MiB file and its 2 MiB PNG, both in base64.
const _largestReply = 24 * 1024 * 1024;

/// The window answers screen requests and the Browser answers tab requests.
class BrowserConnection {
  BrowserConnection(
    this.origin,
    this.sessionId,
    this.browser,
    this.shownBrowser,
    this.changed, {
    required this.windowId,
    required this.screen,
    this.pingInterval = const Duration(seconds: 30),
  });
  final Uri origin;
  final String sessionId, windowId;
  final Future<String> Function(String appId, String viewToken) screen;
  final Future<BrowserSurface> Function(String tabId) browser;

  /// Form reads, fills and image copies reach only a tab on screen.
  final Future<BrowserSurface> Function(String tabId) shownBrowser;
  final void Function(bool) changed;

  /// How often the link proves it still reaches Relay. A link can die with no
  /// close reaching this end (the device slept, or a hop to Relay restarted);
  /// only a ping left unanswered shows it, so the reconnect below runs. The
  /// answer waits behind a reply being sent, and Relay accepts a reply for up
  /// to 30 s, so a shorter interval could cut off a large image copy. Relay's
  /// disconnect error (server/browser.ts) counts two intervals: about a minute.
  final Duration pingInterval;
  WebSocket? _socket;
  Timer? _retry;
  bool _closed = false;
  Future<void> connect() async {
    try {
      final url = origin
          .resolve('/desktop/connect')
          .replace(
            scheme: origin.scheme == 'https' ? 'wss' : 'ws',
            queryParameters: {'session': sessionId, 'window': windowId},
          );
      final socket = await WebSocket.connect(url.toString())
          .timeout(const Duration(seconds: 8));
      if (_closed) {
        await socket.close();
        return;
      }
      _socket = socket..pingInterval = pingInterval;
      changed(true);
      socket.listen(
        (raw) async {
          Json? request;
          try {
            request = jsonDecode(raw as String) as Json;
            if (request['id'] is! String) return;
            final Object data;
            if (request['type'] == 'screen') {
              data = await screen(
                request['appId'] as String,
                request['viewToken'] as String,
              );
            } else {
              if (!_requests.contains(request['type']) ||
                  request['tabId'] is! String) {
                return;
              }
              data = await _browserRequest(request);
            }
            final reply = jsonEncode({'id': request['id'], 'data': data});
            // Relay's end closes the socket, and every request waiting on
            // it, for a larger one.
            if (socket.readyState == WebSocket.open) {
              socket.add(
                utf8.encode(reply).length <= _largestReply
                    ? reply
                    : jsonEncode({
                        'id': request['id'],
                        'error': 'The answer was too large to send.',
                      }),
              );
            }
          } catch (error) {
            if (socket.readyState == WebSocket.open) {
              socket.add(
                jsonEncode({
                  'id': request?['id'],
                  'error': error is StateError ? error.message : '$error',
                }),
              );
            }
          }
        },
        onDone: _disconnected,
        onError: (Object _) {
          _disconnected();
        },
        cancelOnError: true,
      );
    } catch (_) {
      _disconnected();
    }
  }

  Future<Json> _browserRequest(Json request) async {
    final tabId = request['tabId'] as String;
    final tab = ['form', 'fill', 'copyImage'].contains(request['type'])
        ? await shownBrowser(tabId)
        : await browser(tabId);
    return switch (request['type']) {
      'read' => await tab.read(),
      'form' => await tab.readForm(),
      'copyImage' => await tab.copyImage(request['imageId'] as String? ?? ''),
      'fill' => await tab.fillForm(
        request['token'] as String? ?? '',
        request['fields'] as List? ?? [],
      ),
      _ => transcriptPage(
        await tab.loadTranscript(),
        (request['offset'] as num?)?.toInt() ?? 0,
      ),
    };
  }

  void _disconnected() {
    if (_closed) return;
    changed(false);
    _retry?.cancel();
    _retry = Timer(const Duration(seconds: 2), connect);
  }

  void close() {
    _closed = true;
    _retry?.cancel();
    unawaited(_socket?.close());
  }
}
