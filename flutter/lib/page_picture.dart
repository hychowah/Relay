// Page snapshots and the checks for password fields in a Browser or hosted page.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:uuid/uuid.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_wkwebview/webview_flutter_wkwebview.dart';

import 'android_page_snapshot.dart';
import 'page_surface.dart';
import 'windows_web_view.dart';

String? _script;

// A picture's width in pixels and its JPEG quality (1 to 100): sharp enough
// to read the page's text when shown across much of the window, in tens of
// KB. Android takes the width for the longer side: its pages are tall.
const _width = 1000, _quality = 60;

/// assets/page_password.js, a function that tells whether the page has a
/// password field.
Future<String> passwordCheck() async =>
    _script ??= await rootBundle.loadString('assets/page_password.js');

/// Whether the page in [controller] has a password field; yes when the check
/// fails, so a caller that keeps or sends the page never takes it for safe.
Future<bool> pageHasPassword(
  WebViewController controller, {
  bool requireAllFrames = false,
}) async {
  try {
    final found = await controller.runJavaScriptReturningResult(
      '(${await passwordCheck()})($requireAllFrames)',
    );
    return !(found == false || found == 0);
  } catch (_) {
    return true;
  }
}

/// The page in [controller] as a [PagePicture]: on the Mac from the native
/// 'preview' on [channel], on Windows from WebView2, on Android from
/// `PageSnapshot.kt`; null for a PDF in Relay's viewer on the Mac. A
/// password check that fails answers yes, so a picture is never kept of a
/// page that might have a password field.
Future<PagePicture?> pagePicture(
  WebViewController controller,
  MethodChannel channel,
) async {
  if (!Platform.isMacOS && !Platform.isWindows && !Platform.isAndroid) {
    return null;
  }
  final jpeg = await (Platform.isWindows
      ? windowsPageJpeg(controller.platform, width: _width, quality: _quality)
      : Platform.isAndroid
      ? pagePreviewOnAndroid(controller, side: _width, quality: _quality)
      : channel.invokeMethod<Uint8List>('preview', {
          'view': (controller.platform as WebKitWebViewController)
              .webViewIdentifier,
          'width': _width,
          'quality': _quality,
        }));
  if (jpeg == null) return null;
  // After the picture, so a field that a loading page adds meanwhile counts.
  return (jpeg: jpeg, password: await pageHasPassword(controller));
}

/// A fresh image of this web view alone. Windows supplies JPEG through
/// WebView2, while macOS and Android supply PNG.
Future<Uint8List> pageSnapshot(
  WebViewController controller,
  MethodChannel channel,
) async {
  if (Platform.isAndroid) return pageSnapshotOnAndroid(controller);
  if (Platform.isWindows) {
    return await windowsPageJpeg(
          controller.platform,
          width: 2048,
          quality: 90,
        ) ??
        (throw StateError('The page could not be captured.'));
  }
  final webKit = controller.platform as WebKitWebViewController;
  final bytes = await channel.invokeMethod<Uint8List>(
    'snapshot',
    webKit.webViewIdentifier,
  );
  if (bytes == null) throw StateError('The page could not be captured.');
  return bytes;
}

/// Only the app inside the cross-origin frame can check its document.
/// A missing bridge, late reply or overlapping check cannot authorize a shot.
class FrameScreenCheck {
  FrameScreenCheck(this.controller);
  final WebViewController controller;
  String? _id;
  Completer<bool>? _pending;

  Future<bool> allowed() async {
    if (_pending != null) return false;
    final reply = _pending = Completer<bool>();
    final request = jsonEncode({
      'type': 'relay.checkScreen',
      'id': _id = const Uuid().v4(),
    });
    try {
      await controller.runJavaScript('window.relayPresent($request)');
      return await reply.future.timeout(
        const Duration(seconds: 2),
        onTimeout: () => false,
      );
    } finally {
      _id = null;
      _pending = null;
    }
  }

  void answer(Map data) {
    if (data['id'] == _id && _pending?.isCompleted == false) {
      _pending!.complete(data['allowed'] == true);
    }
  }
}
