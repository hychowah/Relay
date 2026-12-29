import 'dart:convert';

import 'package:webview_flutter/webview_flutter.dart';

import '../relay_records.dart';

/// Runs in the page the script that [script] makes from a reply id, and
/// waits up to [within] for the answer it posts. A page's `{error}` throws a
/// StateError, and so does no answer in time, saying [late].
typedef PageAsk = Future<Json> Function(
  String Function(String reply) script,
  Duration within,
  String late,
);

/// The value of [script], an expression that gives JSON text, run in the page
/// in [controller]. Some web views hand the text back as it is and others
/// encode it as JSON once more; both are read here.
Future<Object?> pageJson(WebViewController controller, String script) async {
  final raw = await controller.runJavaScriptReturningResult(script);
  final data = raw is String ? jsonDecode(raw) : raw;
  return data is String ? jsonDecode(data) : data;
}
