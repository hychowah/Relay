// Desktop only. Hide top bar: the bar above the page slides out of view, as
// in a browser's F11, and slides back while the pointer is at the window's
// top edge or on it.
import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'relay_keys.dart';

/// Desktop only. Whether the top bar hides, saved per device, and whether
/// it shows at this moment.
class TopBarHiding extends ChangeNotifier {
  TopBarHiding(this._prefs) : _on = _prefs.getBool(_key) ?? false;
  static const _key = 'hideTopBar';
  final SharedPreferences _prefs;

  /// Whether the bar hides when nothing keeps it.
  bool get on => _on;
  bool _on;

  /// Whether the bar shows now: always while hiding is off.
  bool get shown => !_on || _pointer || _holds.isNotEmpty;

  bool _pointer = false;
  final _holds = <Object>{};
  Timer? _leaving;
  bool _disposed = false;

  void turn(bool on) {
    if (on == _on) return;
    _on = on;
    unawaited(_prefs.setBool(_key, on));
    notifyListeners();
  }

  void toggle() => turn(!_on);

  /// The pointer came onto the top edge or the bar, or left it. The bar goes
  /// a moment after it leaves, so a pointer that slips off for a moment
  /// keeps it.
  void pointer(bool inside) {
    // The bar under the pointer leaves the screen as the app closes.
    if (_disposed) return;
    _leaving?.cancel();
    if (inside) {
      _set(() => _pointer = true);
    } else {
      _leaving = Timer(
        const Duration(milliseconds: 400),
        () => _set(() => _pointer = false),
      );
    }
  }

  /// Keeps the bar shown while [reason] holds it, such as an address
  /// being typed or the workspace menu being open. Only its holder releases
  /// it, with `held` false.
  void hold(Object reason, bool held) {
    if (_disposed) return;
    _set(() => held ? _holds.add(reason) : _holds.remove(reason));
  }

  void _set(void Function() change) {
    final was = shown;
    change();
    if (shown != was) notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    _leaving?.cancel();
    super.dispose();
  }
}

/// Desktop only. The top bar ([child], [height] tall) as far out as [shown]
/// says, from 0 (only a thin edge at the top) to 1 (all of it); the pointer
/// on it keeps it out. The shortcut works wherever Flutter's focus is.
class TopBar extends StatefulWidget {
  const TopBar(
    this.hiding, {
    super.key,
    required this.shown,
    required this.height,
    required this.child,
  });
  final TopBarHiding hiding;
  final double shown;
  final double height;
  final Widget child;

  /// What shows of a hidden bar: the edge the pointer brings it out from.
  static const edge = 4.0;

  @override
  State<TopBar> createState() => _TopBarState();
}

class _TopBarState extends State<TopBar> {
  @override
  void initState() {
    super.initState();
    HardwareKeyboard.instance.addHandler(_shortcut);
  }

  bool _shortcut(KeyEvent event) {
    // Held down, the key turns hiding once.
    if (!RelayKey.hideTopBar.accepts(event, repeats: false)) return false;
    // A dialog over the workspace keeps the keyboard.
    if (ModalRoute.isCurrentOf(context) == false) return false;
    widget.hiding.toggle();
    return true;
  }

  @override
  void dispose() {
    HardwareKeyboard.instance.removeHandler(_shortcut);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => _BarPointer(
    onPointer: widget.hiding.pointer,
    child: SizedBox(
      height: TopBar.edge + (widget.height - TopBar.edge) * widget.shown,
      child: _SlideOut(height: widget.height, child: widget.child),
    ),
  );
}

/// [child] at its full [height], with only its bottom part showing in a
/// shorter space, so a bar slides up out of view as its space shrinks.
class _SlideOut extends StatelessWidget {
  const _SlideOut({required this.height, required this.child});
  final double height;
  final Widget child;

  @override
  Widget build(BuildContext context) => ClipRect(
    child: OverflowBox(
      alignment: Alignment.bottomCenter,
      minHeight: height,
      maxHeight: height,
      child: child,
    ),
  );
}

/// Reports the pointer coming onto this area and leaving it to [onPointer],
/// also when the area leaves the screen under the pointer, which a
/// [MouseRegion] alone does not report. It takes no clicks and hides no
/// hover from what lies under it.
class _BarPointer extends StatefulWidget {
  const _BarPointer({required this.onPointer, required this.child});
  final ValueChanged<bool> onPointer;
  final Widget child;

  @override
  State<_BarPointer> createState() => _BarPointerState();
}

class _BarPointerState extends State<_BarPointer> {
  bool _inside = false;

  void _report(bool inside) {
    _inside = inside;
    widget.onPointer(inside);
  }

  @override
  void dispose() {
    if (_inside) widget.onPointer(false);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => MouseRegion(
    opaque: false,
    hitTestBehavior: HitTestBehavior.translucent,
    onEnter: (_) => _report(true),
    onExit: (_) => _report(false),
    child: widget.child,
  );
}
