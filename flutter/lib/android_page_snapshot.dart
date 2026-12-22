// Android only. Pictures of a page for reports or the agent (`PageSnapshot.kt`).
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

/// Android only. The same part of the page as a JPEG of [quality] (1 to 100),
/// at most [side] pixels on its longer side.
Future<Uint8List?> pagePreviewOnAndroid(
  WebViewController controller, {
  required int side,
  required int quality,
}) => _browserChannel.invokeMethod<Uint8List>('preview', {
  'view': (controller.platform as AndroidWebViewController).webViewIdentifier,
  'side': side,
  'quality': quality,
});
