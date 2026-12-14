// Desktop only: reads Relay's memory and each loaded web page's memory in one
// native call.
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:webview_flutter_platform_interface/webview_flutter_platform_interface.dart';
import 'package:webview_flutter_wkwebview/webview_flutter_wkwebview.dart';

import 'page_surface.dart';
import 'tab_memory.dart';
import 'windows_web_view.dart';

/// Desktop only. Reads Relay's memory and each page's web process memory in one
/// native call; a page whose web process has not started yet is left out. On
/// macOS this queries `memory` on [channel] for each WKWebView; on Windows it
/// reads each WebView2's renderer process through [windowsReadMemory]. Throws
/// [UnsupportedError] on other platforms.
Future<MemoryReading> readWebViewMemory(
  Map<PlatformWebViewController, PageSurface> pages,
  MethodChannel channel,
) async {
  if (Platform.isWindows) {
    final reading = await windowsReadMemory(pages.keys);
    return (
      app: reading.app,
      pages: {
        for (final MapEntry(:key, :value) in reading.pages.entries)
          ?pages[key]: value,
      },
    );
  }
  if (!Platform.isMacOS) {
    throw UnsupportedError(
      'Reading page memory is supported on macOS and Windows only.',
    );
  }
  final views = <int, PageSurface>{
    for (final MapEntry(:key, value: page) in pages.entries)
      (key as WebKitWebViewController).webViewIdentifier: page,
  };
  final reading = await channel.invokeMapMethod<String, Object?>(
    'memory',
    views.keys.toList(),
  );
  return (
    app: reading?['app'] as int? ?? 0,
    pages: {
      for (final MapEntry(:key, :value)
          in (reading?['views'] as Map? ?? const {}).entries)
        ?views[key]: (
          process: (value as List)[0] as int,
          bytes: value[1] as int,
        ),
    },
  );
}
