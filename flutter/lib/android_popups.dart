// Android only. Sign-in popups that Browser pages open (`BrowserPopups.kt`)
// and their link taps that address switching takes (`LinkTabs.kt`).
import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_android/webview_flutter_android.dart';

const _browserChannel = MethodChannel('app.relay/browser');

/// Android only. Makes [controller]'s page open a sized window, as sign-in
/// pages ask, as a popup over the app that stays joined to the page, so the
/// sign-in can report back and close, and, while address switching is on,
/// send a person's link tap to Relay as `openInNewTab` with the returned web
/// view id. Call it once the page's navigation delegate is set, with the
/// browser channel's handler answering the popup's `allowPopupPage` calls.
Future<int> watchNewPagesOnAndroid(WebViewController controller) async {
  final view =
      (controller.platform as AndroidWebViewController).webViewIdentifier;
  await _browserChannel.invokeMethod<void>('newPages', {'view': view});
  return view;
}
