// A web page's password check (assets/page_password.js) and, on the desktop,
// its picture for tab_pictures.dart.
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_wkwebview/webview_flutter_wkwebview.dart';

import 'page_surface.dart';
import 'windows_web_view.dart';

String? _script;

// A picture's width in pixels and its JPEG quality (1 to 100): sharp enough
// to read the page's text when shown across much of the window, in tens of
// KB. The Mac and Windows both make it to these.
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

/// Desktop only. The page in [controller] as a [PagePicture]: on the Mac from
/// the native 'preview' on [channel], on Windows from WebView2; null where
/// there is none (a PDF in Relay's viewer on the Mac, another platform). A
/// password check that fails answers yes, so a picture is never kept of a
/// page that might have a password field.
Future<PagePicture?> pagePicture(
  WebViewController controller,
  MethodChannel channel,
) async {
  if (!Platform.isMacOS && !Platform.isWindows) return null;
  final (jpeg, hasPassword) = await (
    Platform.isWindows
        ? windowsPageJpeg(controller.platform, width: _width, quality: _quality)
        : channel.invokeMethod<Uint8List>('preview', {
            'view': (controller.platform as WebKitWebViewController)
                .webViewIdentifier,
            'width': _width,
            'quality': _quality,
          }),
    pageHasPassword(controller),
  ).wait;
  return jpeg == null ? null : (jpeg: jpeg, password: hasPassword);
}
