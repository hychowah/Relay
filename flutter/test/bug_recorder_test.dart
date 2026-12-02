import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/bug_recorder.dart';

void main() {
  testWidgets(
    'a recording names each key with the modifier keys held, not in a hidden field or after stop',
    (tester) async {
      final hidden = FocusNode();
      addTearDown(hidden.dispose);
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(body: TextField(focusNode: hidden, obscureText: true)),
        ),
      );
      final recorder = BugRecorder()..start();

      await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
      await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
      await tester.sendKeyEvent(LogicalKeyboardKey.keyF);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);
      await tester.sendKeyEvent(LogicalKeyboardKey.space);
      hidden.requestFocus();
      await tester.pump();
      await tester.sendKeyEvent(LogicalKeyboardKey.keyA);
      hidden.unfocus();
      await tester.pump();
      // Keys typed to describe the bug are not noted, unless it goes on.
      recorder.stopPressed();
      await tester.sendKeyEvent(LogicalKeyboardKey.keyB);
      recorder.resume();
      await tester.sendKeyEvent(LogicalKeyboardKey.keyC);
      recorder.stop();
      await tester.sendKeyEvent(LogicalKeyboardKey.keyD);

      expect(
        [
          for (final event in recorder.events)
            if (event['type'] == 'key') event['key'],
        ],
        ['Ctrl+Shift+F', 'Space', 'C'],
      );
    },
  );
}
