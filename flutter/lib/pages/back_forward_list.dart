import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_android/webview_flutter_android.dart';
import 'package:webview_flutter_wkwebview/webview_flutter_wkwebview.dart';

import 'browser_route.dart';
import 'page_picture.dart';
import '../tab_files.dart';
import 'windows_web_view.dart';

const _browserChannel = MethodChannel('app.relay/browser');

/// A Browser tab's back-forward list, kept in the tab's file on this device
/// so Back and Forward still work after the tab's page was unloaded or Relay
/// restarted. One for each web view; without [_files] nothing is kept.
///
/// The Mac and Android keep the engine's own state, which also holds scroll
/// positions and what a form sent. That can be a password, so nothing is kept
/// of a web view that has loaded a page with a password field, nor, by their
/// native side, of one that has shown a form's result. Windows keeps addresses
/// only.
class BackForwardList {
  BackForwardList(this._controller, this._files, this._tabId, this._route);
  final WebViewController _controller;
  final TabFiles? _files;
  final String _tabId;
  final BrowserRoute _route;
  bool _password = false, _closed = false;
  String? _next;
  Future<void>? _keeping;

  /// Keeps the list as it is now, [address] being the page shown. Calls
  /// during a running keep become one more keep after it.
  Future<void> keep(String address) {
    if (_files == null || _closed) return Future.value();
    _next = address;
    return _keeping ??= _keepLatest().whenComplete(() => _keeping = null);
  }

  Future<void> _keepLatest() async {
    while (_next != null) {
      final address = _next!;
      _next = null;
      final state = await _read(address).catchError((Object _) => null);
      if (_closed) return;
      await _files!.keep(
        _tabId,
        state == null ? null : [...utf8.encode(_heading(address)), ...state],
      );
    }
  }

  /// Leaves the file as it is from here on. Call it before the closed web view
  /// loads anything else, which is no page of the tab's.
  void close() => _closed = true;

  /// Gives the web view, which has loaded nothing yet, the kept list and
  /// starts loading its current page. False when nothing usable is kept for
  /// [address], which the caller then loads. The list never decides where the
  /// tab goes: one kept for another address or route is not used.
  Future<bool> reopen(String address) async {
    final kept = await _files?.read(_tabId);
    final heading = utf8.encode(_heading(address));
    if (_closed || kept == null || kept.length <= heading.length) return false;
    for (var i = 0; i < heading.length; i++) {
      if (kept[i] != heading[i]) return false;
    }
    final state = Uint8List.sublistView(kept, heading.length);
    try {
      return Platform.isWindows
          ? await reopenWindowsBackForwardList(_controller.platform, state)
          : await _browserChannel.invokeMethod<bool>('reopenBackForwardList', {
                  'view': _view,
                  'list': state,
                }) ??
                false;
    } catch (_) {
      return false;
    }
  }

  String _heading(String address) => '${_route.name} $address\n';

  Future<Uint8List?> _read(String address) async {
    if (!address.startsWith(RegExp('https?://'))) return null;
    if (Platform.isWindows) {
      return windowsBackForwardList(_controller.platform);
    }
    _password = _password || await pageHasPassword(_controller);
    if (_password) return null;
    return _browserChannel.invokeMethod<Uint8List>('backForwardList', {
      'view': _view,
    });
  }

  int? get _view => switch (_controller.platform) {
    final WebKitWebViewController view => view.webViewIdentifier,
    final AndroidWebViewController view => view.webViewIdentifier,
    _ => null,
  };
}
