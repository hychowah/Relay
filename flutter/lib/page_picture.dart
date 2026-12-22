// A web page's password check (assets/page_password.js) and its small picture,
// for tab_pictures.dart (desktop only) and report_pictures.dart.
import 'dart:io';

import 'package:flutter/services.dart';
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
Future<bool> pageHasPassword(WebViewController controller) async {
  try {
    final found = await controller.runJavaScriptReturningResult(
      '(${await passwordCheck()})()',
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
