// Android only. The touches each page's web view receives, as notes in bug
// recordings (`PageTouches.kt`).
import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_android/webview_flutter_android.dart';

import 'relay_api.dart';

const _browserChannel = MethodChannel('app.relay/browser');
const _touchChannel = MethodChannel('app.relay/page-touches');

/// The pages whose touches are noted, by web view: where each note goes and
/// the tab title it carries.
final _pages = <int, (BugRecorder, String Function())>{};

/// Android only. For the page's whole life, adds a `touch` page note to
/// [recorder], while it records, for each touch sequence (first finger down
/// to lift or cancel) that [controller]'s web view receives: where it began
/// (`x`, `y`), how far its first finger moved (`dx`, `dy`), its `moves`,
/// `ms`, `end` (`up` or `cancel`), the most `fingers` down, and `unfinished`,
/// the sequences on this web view since it opened that got a new first touch
/// before they ended. Positions are logical pixels in the web view. Scrolling
/// inside the page, as in an app tab's frame, is not seen.
void recordTouchesOnAndroid(
  WebViewController controller,
  BugRecorder recorder,
  String Function() tab,
) {
  if (_pages.isEmpty) _touchChannel.setMethodCallHandler(_touched);
  final view =
      (controller.platform as AndroidWebViewController).webViewIdentifier;
  _pages[view] = (recorder, tab);
  // A page without its web view goes without touch notes.
  _browserChannel
      .invokeMethod<void>('watchTouches', {'view': view})
      .catchError((Object _) {});
}

/// Android only. Stops noting [controller]'s touches, as its page closes.
void forgetTouchesOnAndroid(WebViewController controller) => _pages.remove(
  (controller.platform as AndroidWebViewController).webViewIdentifier,
);

Future<void> _touched(MethodCall call) async {
  final note = Map<String, Object?>.from(call.arguments as Map);
  if (_pages[note.remove('view')] case (final recorder, final tab)) {
    recorder.pageNote({'kind': 'touch', 'tab': tab(), ...note});
  }
}
