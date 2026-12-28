// Desktop only (macOS): Relay hands a web page the keyboard, as when the tab
// search picks its tab. The Mac window otherwise gives a page the keyboard
// only on the user's press on it (MainFlutterWindow.swift). The window takes
// Relay's own keys from a page that has it.
import 'dart:async';

import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_wkwebview/webview_flutter_wkwebview.dart';

import '../relay_keys.dart';

const _channel = MethodChannel('app.relay/browser');

/// Desktop only (macOS). Tells the window Relay's own keys ([RelayKey]), so
/// it sends them to Flutter before a page with the keyboard could keep them:
/// each by the character it types or, matched by its place, by its key code,
/// and whether Shift is held with Cmd. Call it at startup, before any page.
void sendRelayKeys() {
  final keys = [
    for (final relayKey in RelayKey.values)
      for (final (physical, logical) in relayKey.keys)
        {
          'shift': relayKey.shift,
          if (relayKey.byPlace)
            'keyCode': kMacOsToPhysicalKey.entries
                .firstWhere((entry) => entry.value == physical)
                .key
          else
            'character': logical.keyLabel.toLowerCase(),
        },
  ];
  unawaited(_channel.invokeMethod<void>('relayKeys', keys));
}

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
