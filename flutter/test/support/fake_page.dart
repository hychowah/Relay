import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:relay_flutter/pages/browser_route.dart';
import 'package:relay_flutter/pages/page_surface.dart';
import 'package:relay_flutter/relay_api.dart';

class FakePage extends PageSurface with BrowserSurface {
  @override
  BrowserSurface? get browser => spec.browser ? this : null;
  FakePage(this.spec, this.changed);
  final PageSpec spec;
  final void Function(bool) changed;
  bool disposed = false;
  Json? lastCommand, result;
  final commands = <Json>[];
  Completer<Json>? pending;
  Completer<void>? loading;
  Uint8List? frame;
  @override
  Uint8List? icon;
  @override
  PageBlocking? blocking;
  final navigated = <String>[];

  @override
  Widget get widget => SizedBox.expand(
    key: ValueKey('page-${spec.id}'),
    child: Text('View ${spec.name}'),
  );
  @override
  late String title = spec.name;
  // A page made to load an address has none until it gets there.
  @override
  late String url = spec.startPage ? 'https://example.com/desk' : 'about:blank';
  Json? transcript;
  StateError? transcriptError;
  int transcriptLoads = 0, timeReads = 0;
  double? time;
  String selection = 'selected passage';
  int generation = 5, selectionRefreshes = 0;
  @override
  Future<void> refreshSelection() async {
    selectionRefreshes++;
  }

  int keyboardTaken = 0;
  @override
  void takeKeyboard() => keyboardTaken++;

  /// What the shell listens to this page's scrolling with, if anything.
  ValueChanged<double>? scrolled;
  @override
  void watchScroll(ValueChanged<double>? onScroll) => scrolled = onScroll;

  /// What a report form shown in this page says; null in any other page.
  late Json? form = '${spec.appView?['url']}'.contains('reportForm=1')
      ? {}
      : null;
  @override
  Future<void> sendReport(Json data) async {}

  @override
  Json get context => form != null
      ? {'viewId': 'reportForm', 'state': form}
      : {
          'viewId': spec.browser ? 'browser' : 'room',
          'generation': generation,
          'selection': selection,
          'state': spec.browser
              ? {'sessionId': spec.sessionId, 'tabId': spec.id}
              : {'zone': 'work'},
        };
  @override
  Future<void> get ready => loading?.future ?? Future.value();
  @override
  bool get canCapture => frame != null;
  @override
  Future<Uint8List> snapshot() async => frame!;
  PagePicture? picture;
  int previews = 0;
  @override
  Future<PagePicture?> preview() async {
    previews++;
    return picture;
  }

  @override
  Future<Json> read() async => {'text': 'Desk: 150 by 80 cm', 'url': url};
  bool sound = false;
  @override
  Future<bool> playing() async => sound;
  @override
  Future<Json> loadTranscript() async {
    transcriptLoads++;
    if (transcriptError case final error?) throw error;
    return transcript!;
  }

  @override
  Future<double?> playbackTime() async {
    timeReads++;
    return time;
  }

  static Object? navigateError;

  /// Fails a load after the page left for its address, with nothing to show.
  static Object? answerError;

  /// As on the Mac, whose failed page shows nothing in its place.
  @override
  late bool empty = !spec.startPage;

  /// Holds the end of a load after the page is at its address.
  Completer<void>? slow;
  @override
  Future<void> navigate(String text, {bool restoring = false}) async {
    if (navigateError != null) throw navigateError!;
    navigated.add(restoring ? 'restore $text' : text);
    _leave(text);
    await slow?.future;
    empty = false;
  }

  // A view the agent shows is not the user's change.
  void _leave(String text, {bool manual = true}) {
    startLoad();
    url = '${browserAddress(text)}';
    changed(manual);
    endLoad(failed: answerError != null);
    if (answerError != null) throw answerError!;
  }

  final cues = <PageCue?>[];
  @override
  Future<void> showAgent(PageCue? cue) async => cues.add(cue);

  @override
  bool pdf = false;
  @override
  bool canGoBack = false, canGoForward = false;
  @override
  bool get canHighlight => spec.browser;
  final actions = <String>[];
  @override
  Future<void> goBack() async => actions.add('back');
  @override
  Future<void> browserAction(String action) async => actions.add(action);

  @override
  bool fullScreen = false;
  final screenFills = <bool>[];
  @override
  Future<void> fillScreen(bool on) async {
    screenFills.add(on);
    if (!on) fullScreen = false;
  }

  @override
  Future<Json> present(Json command) async {
    commands.add(lastCommand = command);
    final shown = command['intent']?['state']?['url'];
    if (shown is String && answerError != null) _leave(shown, manual: false);
    final answer = pending == null
        ? result ?? {'status': 'applied', 'context': context}
        : await pending!.future;
    if (answer['status'] == 'applied' && shown is String) {
      _leave(shown, manual: false);
      empty = false;
    }
    return answer;
  }

  final cancelled = <String>[];
  @override
  void cancel(String id) => cancelled.add(id);
  @override
  void dispose() {
    disposed = true;
  }
}
