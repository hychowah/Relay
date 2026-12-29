// Android only. The touches each page's web view receives, as notes for bug
// reports (`PageTouches.kt`), and the title that a page's screen notes carry.
import 'dart:async';

import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_android/webview_flutter_android.dart';

import 'page_surface.dart';
import '../relay_api.dart';

const _browserChannel = MethodChannel('app.relay/browser');
const _touchChannel = MethodChannel('app.relay/page-touches');

/// The pages whose touches are noted, by web view: where each note goes, the
/// tab title it carries and the page to ask whether its script runs.
final _pages = <int, (BugRecorder, PageSurface, WebViewController)>{};

/// How long a touch note waits for the page's script to answer.
const _answerWait = Duration(seconds: 2);

/// Android only. For the page's whole life, adds a `touch` page note to
/// [recorder] for each touch sequence (first finger down to lift or cancel)
/// that [controller]'s web view receives: where it began
/// (`x`, `y`), how far its first finger moved (`dx`, `dy`), its `moves`,
/// `ms`, `end` (`up` or `cancel`), the most `fingers` down, `fps`, how
/// often the window drew a second meanwhile (null for a short touch), and
/// `unfinished`, the sequences on this web view since it opened that got a new
/// first touch before they ended. Positions are logical pixels in the web view. Scrolling
/// inside the page, as in an app tab's frame, is not seen.
///
/// Each note also says whether the page's script runs: `answerMs`, how long
/// the page took to answer a trivial script after the touch ended, null
/// without an answer within two seconds. A touch before the route is ready
/// omits it because the page is not asked. An app tab's answer adds
/// `hostPresses`, the presses its host page has had on itself, outside the
/// app's frame, since it opened (`flutter-host.html`).
///
/// This also starts the page's screen notes, as it goes on and off the screen
/// (`ScreenNotes.kt`); [pageTitleOnAndroid] names the tab in them.
void recordTouchesOnAndroid(
  WebViewController controller,
  BugRecorder recorder,
  PageSurface page,
) {
  if (_pages.isEmpty) _touchChannel.setMethodCallHandler(_touched);
  final view =
      (controller.platform as AndroidWebViewController).webViewIdentifier;
  _pages[view] = (recorder, page, controller);
  // A page without its web view goes without touch notes.
  _browserChannel
      .invokeMethod<void>('watchPage', {'view': view})
      .catchError((Object _) {});
}

/// Android only. Stops noting [controller]'s touches, as its page closes.
void forgetTouchesOnAndroid(WebViewController controller) => _pages.remove(
  (controller.platform as AndroidWebViewController).webViewIdentifier,
);

/// Android only. The title of the tab whose page is in web view [view], null
/// once the page has closed.
String? pageTitleOnAndroid(int view) => _pages[view]?.$2.title;

Future<void> _touched(MethodCall call) async {
  final note = Map<String, Object?>.from(call.arguments as Map);
  if (_pages[note.remove('view')]
      case (final recorder, final page, final controller)
      when recorder.noting) {
    if (page.browser?.routeReady == false) {
      recorder.pageNote({'kind': 'touch', 'tab': page.title, ...note});
      return;
    }
    final ended = DateTime.now().millisecondsSinceEpoch;
    final watch = Stopwatch()..start();
    Object? answer;
    try {
      answer = await controller
          .runJavaScriptReturningResult(
            "typeof relayHostPresses === 'number' ? relayHostPresses : -1",
          )
          .timeout(_answerWait);
    } catch (_) {
      // No answer in time, or the page closed: the note says so with null.
    }
    recorder.pageNote({
      'kind': 'touch',
      'tab': page.title,
      ...note,
      'answerMs': answer == null ? null : watch.elapsedMilliseconds,
      if (answer is num && answer >= 0) 'hostPresses': answer.toInt(),
    }, ended);
  }
}
