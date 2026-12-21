// Android only. A picture of a page for a report or the agent (`PageSnapshot.kt`).
import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_android/webview_flutter_android.dart';

const _browserChannel = MethodChannel('app.relay/browser');

/// Android only. A PNG of the part of [controller]'s page shown on screen.
/// Flutter's picture of the window leaves native pages out, so the window
/// capture paints this under the page.
Future<Uint8List> pageSnapshotOnAndroid(WebViewController controller) async {
  final bytes = await _browserChannel.invokeMethod<Uint8List>('snapshot', {
    'view': (controller.platform as AndroidWebViewController).webViewIdentifier,
  });
  if (bytes == null) throw StateError('The page could not be captured.');
  return bytes;
}
