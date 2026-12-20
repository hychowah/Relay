// Android only. The phone's pages sliding across when another tab shows.
import 'package:material_ui/material_ui.dart';

import 'workspace.dart';

/// Android only. A tab switch on the phone at page level, in step with the
/// bar's pill: the page left behind slides a little left as it fades out,
/// then the shown page slides in from the right as it fades in. The page
/// left behind stays on screen, out of reach of touches, until it has faded.
/// Panes of a split, on a wide screen, change at once, as do pages where the
/// phone asks for less motion.
class PageSwitch extends ChangeNotifier {
  PageSwitch(this._w, TickerProvider vsync)
    : _run = AnimationController(
        vsync: vsync,
        duration: const Duration(milliseconds: 300),
        value: 1,
      ),
      _shown = _w.active {
    _w.addListener(_follow);
    _run.addStatusListener((status) {
      if (status != AnimationStatus.completed || _left == null) return;
      _left = null;
      notifyListeners();
    });
  }

  /// How far each page travels.
  static const _travel = 30.0;

  /// The part of the switch the page left behind takes to fade out, before
  /// the shown page fades in.
  static const _fadeOut = .35;

  final Workspace _w;
  final AnimationController _run;
  WorkspaceTab? _shown, _left;

  void _follow() {
    final now = _w.active;
    if (now == _shown) return;
    final left = _shown;
    _shown = now;
    // A switch before the shown page came into view, as on a double tap,
    // leaves the page that was fading out to go on, or brings it back at
    // once when it is shown again; the page never seen never leaves.
    if (_run.isAnimating && _run.value < _fadeOut) {
      if (now == _left) {
        _left = null;
        _run.value = 1;
      }
      return;
    }
    // A closed tab has no page left to fade.
    _left = left != null && left.page != null && _w.tabs.contains(left)
        ? left
        : null;
    _run.forward(from: 0);
  }

  /// [page], the page of [tab], placed for the switch: on screen while
  /// [shown] or fading out, moved and faded while the switch runs unless
  /// it shows in a split.
  Widget place(
    BuildContext context,
    WorkspaceTab tab,
    Widget page, {
    required bool shown,
    required bool split,
  }) => AnimatedBuilder(
    animation: Listenable.merge([_run, this]),
    child: page,
    builder: (context, page) {
      final still = split || MediaQuery.disableAnimationsOf(context);
      final leaving = !still && tab == _left;
      final t = still ? 1.0 : _run.value;
      final along = Curves.fastOutSlowIn.transform(t);
      final (dx, opacity) = leaving
          ? (-_travel * along, 1 - const Interval(0, _fadeOut).transform(t))
          : (
              _travel * (1 - along),
              const Interval(_fadeOut, 1, curve: Curves.easeOut).transform(t),
            );
      // The same widgets in every state, so the native page is never
      // recreated.
      return Offstage(
        offstage: !shown && !leaving,
        child: IgnorePointer(
          ignoring: leaving,
          child: Transform.translate(
            offset: Offset(dx, 0),
            child: Opacity(opacity: opacity, child: page),
          ),
        ),
      );
    },
  );

  @override
  void dispose() {
    _w.removeListener(_follow);
    _run.dispose();
    super.dispose();
  }
}
