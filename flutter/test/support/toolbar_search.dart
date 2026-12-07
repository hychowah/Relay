import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

const _hint = 'Search tabs or type a web address';

/// The toolbar search's field, while the search is open.
final toolbarField = find.byWidgetPredicate(
  (w) => w is TextField && w.decoration?.hintText == _hint,
);

/// Opens the toolbar's search from the Relay mark, unless it is open.
Future<void> openToolbarSearch(WidgetTester tester) async {
  if (toolbarField.evaluate().isNotEmpty) return;
  await tester.tap(find.byTooltip(_hint));
  await tester.pumpAndSettle();
}

/// Presses [key] with Ctrl, or with Cmd on the Mac, and [shift] if asked.
Future<void> pressCommand(
  WidgetTester tester,
  LogicalKeyboardKey key, {
  bool shift = false,
}) async {
  final command = defaultTargetPlatform == TargetPlatform.macOS
      ? LogicalKeyboardKey.metaLeft
      : LogicalKeyboardKey.controlLeft;
  await tester.sendKeyDownEvent(command);
  if (shift) await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
  await tester.sendKeyEvent(key);
  if (shift) await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
  await tester.sendKeyUpEvent(command);
  await tester.pumpAndSettle();
}
