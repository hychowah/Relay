import 'dart:async';

import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';

import 'page_script.dart';
import 'page_surface.dart';
import 'relay_api.dart';

/// While a bug is recorded, notes when each load of a Browser page starts and
/// how it ends, and every [_every] in between how far it has come
/// (assets/page_load.js). Without these a load that never finishes looks the
/// same whether the site did not answer or its page was there all along.
///
/// It follows [BrowserSurface.loadProgress] for the page's life; every load
/// ends there, with the page closed at the latest, so nothing needs disposing.
class PageLoadTrace {
  PageLoadTrace(this._page, this._controller, this._records) {
    _surface.loadProgress.addListener(_moved);
  }

  final PageSurface _page;
  final WebViewController _controller;
  final RelayApi? _records;
  BrowserSurface get _surface => _page.browser!;
  static const _every = Duration(seconds: 5);
  static String? _script;
  // The load under way. It is timed even while nothing is recorded, so a
  // recording started during a load that hangs still says how long it has.
  Stopwatch? _taken;
  Timer? _timer;

  void _moved() {
    final progress = _surface.loadProgress.value;
    if (progress == 0) {
      _timer?.cancel();
      _taken = Stopwatch()..start();
      _timer = Timer.periodic(_every, (_) => _wait());
      _note('load started');
    } else if (progress == null) {
      _timer?.cancel();
      _note(switch (_surface) {
        BrowserSurface(loadClosed: true) => 'load cut off',
        BrowserSurface(loadFailed: true) => 'load failed',
        _ => 'load finished',
      });
      _taken = null;
    }
  }

  Future<void> _wait() async {
    if (_records?.recorder?.recording != true) return;
    final load = _taken;
    Object? page;
    try {
      _script ??= await rootBundle.loadString('assets/page_load.js');
      page = await pageJson(
        _controller,
        'JSON.stringify(($_script)())',
      ).timeout(const Duration(seconds: 4));
    } catch (_) {
      // The note says that the page did not answer.
    }
    // The load may have ended meanwhile, or another begun.
    if (load != _taken) return;
    _note('load waiting', {
      'percent': (_surface.loadProgress.value! * 100).round(),
      'page': page is Map ? _answer(page) : 'no answer',
    });
  }

  // The page's own scripts can change what it answers, so only the known
  // fields are taken, each short.
  static Json _answer(Map page) {
    String cut(String text) =>
        text.length > 200 ? text.substring(0, 200) : text;
    return {
      for (final key in ['address', 'state'])
        if (page[key] case final String text) key: cut(text),
      for (final key in ['answeredMs', 'filesLoaded', 'filesWaiting'])
        if (page[key] case final num number) key: number,
      if (page['waitingFor'] case final List files)
        'waitingFor': [
          for (final file in files.take(10))
            if (file is String) cut(file),
        ],
    };
  }

  void _note(String kind, [Json details = const {}]) =>
      _records?.recorder?.pageNote({
        'tab': _page.title,
        'kind': kind,
        'url': _page.url,
        'afterMs': _taken?.elapsedMilliseconds,
        ...details,
      });
}
