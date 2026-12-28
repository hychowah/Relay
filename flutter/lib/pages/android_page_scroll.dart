// Android only. A page's own scrolling, as its web view reports it.
import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:webview_flutter/webview_flutter.dart';

/// Android only. Calls [onScroll] with the vertical scroll offset of
/// [controller]'s page, in logical pixels, each time it changes; null stops.
/// Android's WebView reports it in physical pixels.
void scrollOnAndroid(
  WebViewController controller,
  ValueChanged<double>? onScroll,
) {
  final ratio = PlatformDispatcher.instance.implicitView!.devicePixelRatio;
  unawaited(
    controller.setOnScrollPositionChange(
      onScroll == null ? null : (change) => onScroll(change.y / ratio),
    ),
  );
}
