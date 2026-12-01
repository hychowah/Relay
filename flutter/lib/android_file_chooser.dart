// Android only. A page's file input opens the phone's file picker.
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_android/webview_flutter_android.dart';

const _browserChannel = MethodChannel('app.relay/browser');

/// Android only. Makes `<input type="file">` on [controller]'s page open the
/// system picker (`MainActivity.kt`), which hands back only the files the
/// user picks, so Relay needs no storage permission. Android's WebView
/// otherwise ignores the tap.
Future<void> chooseFilesOnAndroid(WebViewController controller) async {
  if (!Platform.isAndroid) return;
  final android = controller.platform as AndroidWebViewController;
  await android.setOnShowFileSelector(
    (params) async =>
        await _browserChannel.invokeListMethod<String>('chooseFiles', {
          'types': params.acceptTypes,
          'multiple': params.mode == FileSelectorMode.openMultiple,
        }) ??
        const [],
  );
}
