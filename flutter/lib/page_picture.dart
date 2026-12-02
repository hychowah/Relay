// A web page's password check (assets/page_password.js) and, on the Mac, its
// small picture for tab_pictures.dart.
import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_wkwebview/webview_flutter_wkwebview.dart';

import 'page_surface.dart';

String? _script;

/// assets/page_password.js, a function that tells whether the page has a
/// password field.
Future<String> passwordCheck() async =>
    _script ??= await rootBundle.loadString('assets/page_password.js');

/// Desktop only (macOS). The page in [controller] as a [PagePicture], from
/// the native 'preview' on [channel]; null where there is none. A password
/// check that fails answers yes, so a picture is never kept of a page that
/// might have a password field.
Future<PagePicture?> pagePicture(
  WebViewController controller,
  MethodChannel channel,
) async {
  final webKit = controller.platform as WebKitWebViewController;
  Future<bool> password() async {
    try {
      final found = await controller.runJavaScriptReturningResult(
        '(${await passwordCheck()})()',
      );
      return !(found == false || found == 0);
    } catch (_) {
      return true;
    }
  }

  final (jpeg, hasPassword) = await (
    channel.invokeMethod<Uint8List>('preview', webKit.webViewIdentifier),
    password(),
  ).wait;
  return jpeg == null ? null : (jpeg: jpeg, password: hasPassword);
}
