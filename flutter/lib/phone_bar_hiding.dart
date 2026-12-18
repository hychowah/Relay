// Android only. The phone's bar below the page slides away while the shown
// page scrolls down and comes back when it scrolls up, as Chrome's and
// Edge's toolbars do.
import 'dart:async';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:webview_flutter/webview_flutter.dart';

import 'page_surface.dart';
import 'phone_bar.dart';

/// Android only. Whether the phone's bar ([PhoneBar]) shows now. It follows
/// the shown page's own scrolling: a scroll down hides it, a scroll up or the
/// page's top brings it back, and so does another page, or none, being
/// shown.
class PhoneBarHiding extends ChangeNotifier {
  bool get shown => _shown;
  bool _shown = true;

  /// How far the page scrolls one way before the bar goes or comes back.
  /// It is more than the bar's height on purpose: hiding the bar makes the
  /// page that much taller, which pulls a page scrolled to its end back up
  /// by as much, and that must not read as a scroll up.
  static const _slack = PhoneBar.height * 1.5;

  PageSurface? _page;

  /// The scroll offset the bar's next change counts from: the lowest seen
  /// while it shows, the highest while it is hidden.
  double? _anchor;
  final _holds = <Object>{};

  /// Listens to [shown]'s scrolling only, and brings the bar out when it is
  /// another page than before; null when no page is on screen. Runs in the
  /// build and never notifies.
  void follow(PageSurface? shown) {
    if (identical(shown, _page)) return;
    _page?.watchScroll(null);
    _page = shown;
    shown?.watchScroll(_scrolled);
    _shown = true;
    _anchor = null;
  }

  /// Keeps the bar shown while [reason] holds it, such as the search being
  /// open. Only its holder releases it, with `held` false; the bar then
  /// stays until the page next scrolls down.
  void hold(Object reason, bool held) {
    held ? _holds.add(reason) : _holds.remove(reason);
    _show(true);
  }

  void _scrolled(double y) {
    final anchor = _anchor ?? y;
    if (_holds.isNotEmpty) {
      _anchor = y;
    } else if (y <= 0) {
      _anchor = y;
      _show(true);
    } else if (_shown ? y - anchor > _slack : anchor - y > _slack) {
      _anchor = y;
      _show(!_shown);
    } else {
      _anchor = _shown ? min(anchor, y) : max(anchor, y);
    }
  }

  void _show(bool shown) {
    if (shown == _shown) return;
    _shown = shown;
    notifyListeners();
  }

  @override
  void dispose() {
    _page?.watchScroll(null);
    super.dispose();
  }
}

/// Android only. Calls [onScroll] with the vertical scroll offset of
/// [controller]'s page, in logical pixels, each time it changes; null stops.
/// Android's WebView reports it in physical pixels.
void scrollOnAndroid(
  WebViewController controller,
  ValueChanged<double>? onScroll,
) {
  final ratio = PlatformDispatcher.instance.implicitView!.devicePixelRatio;
  unawaited(
    controller.setOnScrollPositionChange(
      onScroll == null ? null : (change) => onScroll(change.y / ratio),
    ),
  );
}
