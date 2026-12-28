import 'dart:convert';

import 'package:webview_flutter/webview_flutter.dart';

/// The value of [script], an expression that gives JSON text, run in the page
/// in [controller]. Some web views hand the text back as it is and others
/// encode it as JSON once more; both are read here.
Future<Object?> pageJson(WebViewController controller, String script) async {
  final raw = await controller.runJavaScriptReturningResult(script);
  final data = raw is String ? jsonDecode(raw) : raw;
  return data is String ? jsonDecode(data) : data;
}
