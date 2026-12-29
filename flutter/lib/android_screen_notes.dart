// Android only. What a blink of the whole app can coincide with, as notes for
// bug reports (`ScreenNotes.kt`).
import 'package:flutter/services.dart';
import 'package:package_info_plus/package_info_plus.dart';

import 'pages/pages.dart';
import 'relay_api.dart';

const _browserChannel = MethodChannel('app.relay/browser');
const _screenChannel = MethodChannel('app.relay/screen-notes');

/// Android only. From now on adds a `screen` note to [recorder] each time the
/// app leaves the screen or comes back, the surface Flutter draws on is made
/// or destroyed, or a page's web view goes on or off the screen. Each keeps
/// the time the phone gave it, since a stopped app hears of them late.
void noteScreenOnAndroid(BugRecorder recorder) =>
    _screenChannel.setMethodCallHandler((call) async {
      final note = Map<String, Object?>.from(call.arguments as Map);
      final at = note.remove('at') as int;
      final view = note.remove('view') as int?;
      recorder.add('screen', {
        ...note,
        if (view != null) 'tab': ?pageTitleOnAndroid(view),
      }, at: DateTime.fromMillisecondsSinceEpoch(at));
    });

/// Android only. How this phone draws Relay, for a report being saved: the
/// Relay, Android and WebView versions, whether pages are native layers
/// (Hybrid Composition++), and the memory Relay holds. Null when the phone
/// does not answer; the report is still useful without it.
Future<Json?> androidScreenState() async {
  try {
    final info = await PackageInfo.fromPlatform();
    return {
      'relay': '${info.version}+${info.buildNumber}',
      ...?await _browserChannel.invokeMapMethod<String, Object?>('screenState'),
      'nativeLayers': await HybridAndroidViewController.checkIfSupported(),
    };
  } catch (_) {
    return null;
  }
}
