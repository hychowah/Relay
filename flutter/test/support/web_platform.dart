import 'dart:async';
import 'dart:convert';

import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/pages/browser_transcript.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:webview_flutter_platform_interface/webview_flutter_platform_interface.dart';

class TestWebPlatform extends WebViewPlatform {
  late TestController controller;
  @override
  PlatformWebViewController createPlatformWebViewController(
    PlatformWebViewControllerCreationParams params,
  ) => controller = TestController(params);
  @override
  PlatformNavigationDelegate createPlatformNavigationDelegate(
    PlatformNavigationDelegateCreationParams params,
  ) => TestNavigationDelegate(params);
  @override
  PlatformWebViewWidget createPlatformWebViewWidget(
    PlatformWebViewWidgetCreationParams params,
  ) => TestWebViewWidget(params);
}

class TestWebViewWidget extends PlatformWebViewWidget {
  TestWebViewWidget(super.params) : super.implementation();
  @override
  Widget build(BuildContext context) => const SizedBox.expand();
}

class TestController extends PlatformWebViewController {
  TestController(super.params) : super.implementation();
  late JavaScriptChannelParams channel;
  late TestNavigationDelegate delegate;
  var location = 'https://youtube.test/', history = false;
  final loaded = Completer<Uri>();
  final scripts = <String>[];
  final resultScripts = <String>[];
  @override
  Future<void> setJavaScriptMode(JavaScriptMode mode) async {}
  late Future<void> Function(JavaScriptAlertDialogRequest) alert;
  late Future<bool> Function(JavaScriptConfirmDialogRequest) confirm;
  @override
  Future<void> setOnJavaScriptAlertDialog(
    Future<void> Function(JavaScriptAlertDialogRequest) callback,
  ) async => alert = callback;
  @override
  Future<void> setOnJavaScriptConfirmDialog(
    Future<bool> Function(JavaScriptConfirmDialogRequest) callback,
  ) async => confirm = callback;
  @override
  Future<void> setPlatformNavigationDelegate(
    PlatformNavigationDelegate delegate,
  ) async => this.delegate = delegate as TestNavigationDelegate;
  @override
  Future<void> addJavaScriptChannel(JavaScriptChannelParams params) async {
    channel = params;
  }

  @override
  Future<void> loadRequest(LoadRequestParams params) async {
    if (!loaded.isCompleted) loaded.complete(params.uri);
  }

  @override
  Future<String?> currentUrl() async => location;
  @override
  Future<void> loadHtmlString(String html, {String? baseUrl}) async {}
  @override
  Future<void> runJavaScript(String javaScript) async =>
      scripts.add(javaScript);
  Object playTime = -1;
  bool password = false;
  // What the page's highlight script answers to Highlight.
  String highlighted = 'null';
  // The document on screen, when it is not the tab's address: a load that is
  // under way has moved the address on but not replaced the document.
  String? document;
  // What the page answers about its load; none leaves the ask waiting.
  Json? load;
  Future<void>? holdRead, holdBack;
  num? timeOrigin;
  String _mark = '';

  // Changing location alone (for example, pushState) keeps the same window.
  void replaceDocument(String url) {
    location = url;
    _mark = '';
  }

  @override
  Future<Object> runJavaScriptReturningResult(String javaScript) async {
    resultScripts.add(javaScript);
    if (holdRead != null && javaScript.contains('capturedAt:')) await holdRead;
    if (javaScript.contains('document.readyState')) {
      if (load == null) return Completer<Object>().future;
      final reply = {...load!};
      final assignment = RegExp(r'window\.__relayDocumentMark\?\?="([^"]+)"')
          .firstMatch(javaScript);
      if (assignment != null) {
        if (_mark.isEmpty) _mark = assignment[1]!;
        reply['mark'] = _mark;
      }
      if (!javaScript.contains('performance.timeOrigin')) {
        reply.remove('timeOrigin');
      }
      return jsonEncode(reply);
    }
    return javaScript.endsWith(')(false)')
        ? password
        : javaScript == youtubePlaybackTimeScript
        ? playTime
        : javaScript.startsWith('location.href')
        ? '${document ?? location}\n${(document ?? location).split('#').first}'
        : javaScript.contains('__relayHighlights?.add(')
        ? highlighted
        : jsonEncode({
            'url': location,
            'title': 'YouTube',
            'selection': '',
            if (javaScript.contains('window.__relayDocumentMark'))
              'mark': _mark,
            if (javaScript.contains('performance.timeOrigin'))
              'timeOrigin': ?timeOrigin,
          });
  }

  @override
  Future<bool> canGoBack() async {
    if (holdBack != null) await holdBack;
    return history;
  }

  int wentBack = 0;
  @override
  Future<void> goBack() async => wentBack++;
  @override
  Future<bool> canGoForward() async => false;

  void emit(Json data) =>
      channel.onMessageReceived(JavaScriptMessage(message: jsonEncode(data)));
}

class TestNavigationDelegate extends PlatformNavigationDelegate {
  TestNavigationDelegate(super.params) : super.implementation();
  @override
  Future<void> setOnNavigationRequest(
    NavigationRequestCallback callback,
  ) async {}
  late PageEventCallback started, finished;
  late UrlChangeCallback urlChange;
  @override
  Future<void> setOnPageStarted(PageEventCallback callback) async =>
      started = callback;
  @override
  Future<void> setOnProgress(ProgressCallback onProgress) async {}
  @override
  Future<void> setOnPageFinished(PageEventCallback callback) async =>
      finished = callback;
  @override
  Future<void> setOnUrlChange(UrlChangeCallback callback) async =>
      urlChange = callback;
  @override
  Future<void> setOnWebResourceError(WebResourceErrorCallback callback) async {}
  @override
  Future<void> setOnHttpAuthRequest(
    HttpAuthRequestCallback onHttpAuthRequest,
  ) async {}
}
