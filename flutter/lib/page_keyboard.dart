// Desktop only (macOS): Relay hands a web page the keyboard, as when the tab
// search picks its tab. The Mac window otherwise gives a page the keyboard
// only on the user's press on it (MainFlutterWindow.swift).
import 'dart:async';

import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_wkwebview/webview_flutter_wkwebview.dart';

const _channel = MethodChannel('app.relay/browser');

/// Desktop only (macOS). Makes the page in [controller] the window's first
/// responder, so the keys typed next reach it.
void takePageKeyboard(WebViewController controller) {
  final webKit = controller.platform as WebKitWebViewController;
  unawaited(
    _channel
        .invokeMethod<void>('takeKeyboard', webKit.webViewIdentifier)
        .catchError((_) {}),
  );
}
