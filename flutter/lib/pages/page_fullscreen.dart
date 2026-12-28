// Desktop only. A Browser tab's fullscreen: the page shows an element, such
// as a video, filling its view, and the tab can fill the whole screen. Only
// one tab fills the screen at a time. On the Mac page_fullscreen.js reports
// the page's fullscreen; on Windows WebView2 does ([watchWindowsFullScreen]).
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:uuid/uuid.dart';
import 'package:webview_flutter/webview_flutter.dart';

import 'windows_web_view.dart';

const _browserChannel = MethodChannel('app.relay/browser');

/// Desktop only. The fullscreen of one Browser tab, whose web view is
/// [_controller] and, on the Mac, [_view]; [_changed] redraws the tab.
class PageFullScreen {
  PageFullScreen(
    this._controller, {
    required this._view,
    required this._disposed,
    required this._changed,
  });
  final WebViewController _controller;
  final int Function() _view;
  final bool Function() _disposed;
  final void Function(bool) _changed;

  /// The Browser page filling the screen (desktop only).
  static PageFullScreen? _onScreen;

  /// The window says the user left macOS fullscreen.
  static Future<void> leftScreen() async {
    final page = _onScreen;
    await page?.fill(false);
    if (page != null && !page._disposed()) page._changed(false);
  }

  /// Whether the page shows an element fullscreen.
  bool get on => _on;
  bool _on = false;
  final _key = const Uuid().v4();

  /// Has the page report its fullscreen, on the Mac through a script that
  /// runs at the start of each document.
  Future<void> attach() async {
    if (Platform.isMacOS) {
      final script = await rootBundle.loadString('assets/page_fullscreen.js');
      await _browserChannel.invokeMethod<void>('documentStartScript', {
        'view': _view(),
        'source': script.replaceFirst('RELAY_KEY', jsonEncode(_key)),
      });
    } else if (Platform.isWindows) {
      await watchWindowsFullScreen(_controller.platform, _pageSays);
    }
  }

  /// Takes a `fullscreen:` message from the page's scripts; only one with
  /// this tab's key, which a site's own scripts do not know, counts.
  bool hears(String message) {
    if (!message.startsWith('fullscreen:')) return false;
    final on = message == 'fullscreen:enter:$_key';
    if (!on && message != 'fullscreen:exit:$_key') return true;
    _pageSays(on);
    return true;
  }

  /// A new page starts out of fullscreen; true when the one before was in it.
  bool reset() {
    final wasFullScreen = _on;
    _on = false;
    return wasFullScreen;
  }

  void _pageSays(bool on) {
    if (_disposed() || on == _on) return;
    _on = on;
    _changed(false);
  }

  /// Shows the page on the whole screen, or stops; stopping also ends the
  /// page's fullscreen.
  Future<void> fill(bool on) async {
    if (!Platform.isMacOS && !Platform.isWindows) return;
    if (on) {
      _onScreen = this;
    } else if (_onScreen == this) {
      _onScreen = null;
    }
    try {
      if (!on && _on && !_disposed()) {
        _on = false;
        await (Platform.isWindows
            ? exitWindowsFullScreen(_controller.platform)
            : _controller.runJavaScript('window.__relayExitFullscreen?.()'));
      }
      // Another page took the screen while this one ended its fullscreen.
      if (!on && _onScreen != null) return;
      await _browserChannel.invokeMethod<void>('fillScreen', {
        if (Platform.isMacOS) 'view': _view(),
        'on': on,
      });
    } catch (_) {
      // A closed tab has nothing left to show or end.
    }
  }
}
