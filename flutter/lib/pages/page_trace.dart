import 'dart:async';
import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../relay_api.dart';

/// A Browser page's own notes of the mouse and scrolling
/// (assets/page_trace.js); WebKit gets the mouse from macOS directly, so
/// Relay cannot see this from outside the page. While the user records, every
/// page is traced in full; in the background only a shown tab's is, lightly.
/// One trace belongs to one page; [dispose] it with the page.
class PageTrace {
  PageTrace(this._controller, this._records, this._tab) {
    _recorder?.addListener(_changed);
  }

  final WebViewController _controller;
  final RelayApi? _records;
  // The tab's title, which each note carries.
  final String Function() _tab;
  bool _disposed = false;
  BugRecorder? get _recorder => _records?.recorder;
  static String? _script;

  bool _shown = false;

  /// Whether the page's tab is shown.
  set shown(bool shown) {
    if (shown == _shown) return;
    _shown = shown;
    _changed();
  }

  void _changed() {
    if (!_disposed) unawaited(sync());
  }

  /// Starts or stops the page trace to match the recorder. Each finished
  /// load does this too: a new document starts it, and one WebKit brings back
  /// from its back/forward cache may have to stop it.
  Future<void> sync() async {
    // Android has no page trace. Even the stop script would prevent a new
    // WebView from taking its VPN or local profile when the tab is first shown.
    final recorder = _recorder;
    if (recorder == null) return;
    final full = recorder.recording;
    final light = _shown && recorder.reproducing;
    try {
      if (!full && !light) {
        await _controller.runJavaScript('window.__relayTrace?.stop()');
        return;
      }
      _script ??= await rootBundle.loadString('assets/page_trace.js');
      await _controller.runJavaScript('($_script)($full)');
    } catch (_) {
      // The report goes without the page's own notes.
    }
  }

  // The kinds of note that assets/page_trace.js sends.
  static const _kinds = {
    'trace start',
    'hover',
    'hover lost',
    'pointer',
    'pointer jump',
    'scroll',
    'wheel',
    'script scroll',
    'page focus',
    'page blur',
    'key',
    'resize',
    'visibility',
  };

  // The fields that assets/page_trace.js sends, each with the most text it
  // may hold; 0 for a number or true/false.
  static const _fields = {
    'kind': 20, 'synthetic': 0, 'url': 2000, 'target': 200, 'state': 20, //
    'method': 20, 'value': 120, 'stack': 500, 'skippedBefore': 0, //
    'x': 0, 'y': 0, 'fromX': 0, 'fromY': 0, 'afterMs': 0, 'top': 0, //
    'left': 0, 'width': 0, 'height': 0, 'dx': 0, 'dy': 0, 'events': 0, //
    'pixelRatio': 0, 'zoom': 0, 'focused': 0, 'key': 40,
  };

  /// Adds a batch of the page trace's notes to the recorder. Any script in
  /// the page or its frames can send these while it notes, so only the trace's kinds of note and its fields are taken,
  /// texts cut to their limits, at most 200 a batch and 6,000 characters a
  /// note as saved; the rest count as refused.
  void note(String batch) {
    final recorder = _recorder;
    if (recorder == null || !recorder.noting) return;
    // A real batch covers a second at most; a huge one is not decoded.
    if (batch.length > 200000) {
      recorder.refusedPageNotes++;
      return;
    }
    try {
      final notes = jsonDecode(batch) as List;
      for (final (index, note) in notes.indexed) {
        if (index >= 200 ||
            note is! Map ||
            note['at'] is! int ||
            !_kinds.contains(note['kind'])) {
          recorder.refusedPageNotes++;
          continue;
        }
        final Json details = {
          'tab': _tab(),
          for (final MapEntry(:key, :value) in note.entries)
            if (_fields[key] case final most?)
              if (value is String && most > 0)
                key: value.length > most ? value.substring(0, most) : value
              else if (value is num || value is bool)
                key: value,
        };
        // Text the report escapes, such as control characters, grows when
        // saved; a note's saved size is what counts toward the report's.
        if (jsonEncode(details).length > 6000) {
          recorder.refusedPageNotes++;
          continue;
        }
        recorder.pageNote(details, note['at'] as int);
      }
    } catch (_) {
      recorder.refusedPageNotes++;
    }
  }

  void dispose() {
    _disposed = true;
    _recorder?.removeListener(_changed);
  }
}
