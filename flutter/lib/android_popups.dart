// Android only. Sign-in popups that Browser pages open (`BrowserPopups.kt`).
import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_android/webview_flutter_android.dart';

const _browserChannel = MethodChannel('app.relay/browser');

/// Android only. Makes [controller]'s page open a sized window, as sign-in
/// pages ask, as a popup over the app that stays joined to the page, so the
/// sign-in can report back and close. Call it once the page's navigation
/// delegate is set, with the browser channel's handler answering the
/// popup's `allowPopupPage` calls.
Future<void> openPopupsOnAndroid(WebViewController controller) async {
  await _browserChannel.invokeMethod<void>('popups', {
    'view': (controller.platform as AndroidWebViewController).webViewIdentifier,
  });
}
