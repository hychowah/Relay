// Relay's own keys, which work even while a Browser page has the keyboard.
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';

/// Relay's own keys: each pressed with Cmd on the Mac, Ctrl elsewhere, with
/// Shift when [shift], and no other modifier. They work even while a Browser
/// page has the keyboard: the Mac window (MainFlutterWindow.swift, sent this
/// list by `sendRelayKeys`) and the Windows web view (windows_web_view.dart)
/// take them from the page before its script could keep them. Windows sends
/// number chords directly to TabKeys so a hold can show its progress. A page
/// filling the screen keeps its keys. Each key's
/// handler refuses it under a dialog, which keeps the keyboard.
///
/// A new key is one value here and its handler.
enum RelayKey {
  /// Opens the toolbar's search box (toolbar_search.dart).
  search([(PhysicalKeyboardKey.keyF, LogicalKeyboardKey.keyF)], shift: true),

  /// Opens the toolbar's search box with the Browser tab's address
  /// (toolbar_search.dart).
  address([(PhysicalKeyboardKey.keyL, LogicalKeyboardKey.keyL)]),

  /// Turns Hide top bar on and off (top_bar_hiding.dart).
  hideTopBar([
    (PhysicalKeyboardKey.keyB, LogicalKeyboardKey.keyB),
  ], shift: true),

  /// Opens a new tab (main.dart).
  newTab([(PhysicalKeyboardKey.keyT, LogicalKeyboardKey.keyT)]),

  /// Shows the tab or split shown before this one (previous_tab.dart).
  previousTab([(PhysicalKeyboardKey.backquote, LogicalKeyboardKey.backquote)]),

  /// The top row's digits, whatever the layout: give a tab its number or
  /// show that tab (tab_keys.dart).
  tabNumber([
    (PhysicalKeyboardKey.digit0, LogicalKeyboardKey.digit0),
    (PhysicalKeyboardKey.digit1, LogicalKeyboardKey.digit1),
    (PhysicalKeyboardKey.digit2, LogicalKeyboardKey.digit2),
    (PhysicalKeyboardKey.digit3, LogicalKeyboardKey.digit3),
    (PhysicalKeyboardKey.digit4, LogicalKeyboardKey.digit4),
    (PhysicalKeyboardKey.digit5, LogicalKeyboardKey.digit5),
    (PhysicalKeyboardKey.digit6, LogicalKeyboardKey.digit6),
    (PhysicalKeyboardKey.digit7, LogicalKeyboardKey.digit7),
    (PhysicalKeyboardKey.digit8, LogicalKeyboardKey.digit8),
    (PhysicalKeyboardKey.digit9, LogicalKeyboardKey.digit9),
  ], byPlace: true);

  const RelayKey(this.keys, {this.shift = false, this.byPlace = false});

  /// The keys, each by its place on the keyboard and by what it types.
  final List<(PhysicalKeyboardKey, LogicalKeyboardKey)> keys;
  final bool shift;

  /// Whether a key is matched by its place on the keyboard rather than by
  /// what it types on the user's layout.
  final bool byPlace;

  /// Which of [keys] [event] presses or repeats with this key's modifiers,
  /// or null.
  int? match(KeyEvent event) {
    if (event is KeyUpEvent) return null;
    final index = keys.indexWhere(
      (key) =>
          byPlace ? key.$1 == event.physicalKey : key.$2 == event.logicalKey,
    );
    if (index < 0) return null;
    final pressed = HardwareKeyboard.instance;
    final mac = defaultTargetPlatform == TargetPlatform.macOS;
    final modifiers =
        pressed.isMetaPressed == mac &&
        pressed.isControlPressed != mac &&
        pressed.isShiftPressed == shift &&
        !pressed.isAltPressed;
    return modifiers ? index : null;
  }

  /// The key as a menu shows it; a key matched by its place has none.
  SingleActivator get activator {
    assert(!byPlace && keys.length == 1);
    final mac = defaultTargetPlatform == TargetPlatform.macOS;
    return SingleActivator(
      keys.single.$2,
      control: !mac,
      meta: mac,
      shift: shift,
    );
  }

  /// Whether [event] is this key, pressed or, if [repeats], repeating.
  bool accepts(KeyEvent event, {bool repeats = true}) =>
      (repeats || event is! KeyRepeatEvent) && match(event) != null;
}
