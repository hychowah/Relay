import 'package:flutter/services.dart';
import 'package:flutter_math_fork/flutter_math.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/conversation_view.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/relay_api.dart';

import 'support/fixture.dart';

void main() {
  /// Shows [reply] in the chat and returns what selecting all of it copies.
  Future<String> showAndCopy(WidgetTester tester, String reply) async {
    final f = Fixture()..w.conversationId = 'conversation';
    f.w.snapshot = ConversationSnapshot.fromJson({
      'messages': [
        {'id': 'answer', 'role': 'assistant', 'text': reply},
      ],
      'runs': <Json>[],
      'tools': <Json>[],
    });
    String? copied;
    final messenger = tester.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
      if (call.method == 'Clipboard.setData') {
        copied = (call.arguments as Map)['text'] as String;
      }
      return null;
    });
    addTearDown(
      () => messenger.setMockMethodCallHandler(SystemChannels.platform, null),
    );
    tester.view.physicalSize = const Size(1400, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(RelayApp(workspace: f.w, saveDraft: (_) async {}));
    await tester.pumpAndSettle();
    final answer = find.byType(MarkdownBody);
    await tester.tapAt(tester.getTopLeft(answer) + const Offset(3, 8));
    await tester.pump();
    await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.keyA);
    await tester.sendKeyEvent(LogicalKeyboardKey.keyC);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);
    await tester.pump();
    return copied!;
  }

  testWidgets('equations are drawn in place and copied as their source', (
    tester,
  ) async {
    final copied = await showAndCopy(tester, r'''
With \( w = p_2 - p_1 \) and $x_1$ known:

\[ t = \frac{w \times d_2}{d_1 \times d_2} \]

- **Segments:** also \( 0 \le t \le 1 \).
''');
    expect(find.byType(Math), findsNWidgets(4));
    expect(copied, contains(r'With \( w = p_2 - p_1 \) and $x_1$ known:'));
    expect(copied, contains(r'\[ t = \frac{w \times d_2}{d_1 \times d_2} \]'));
    expect(copied, contains(r'Segments: also \( 0 \le t \le 1 \).'));
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('an equation over several lines is one equation', (tester) async {
    await showAndCopy(tester, r'''
The loss is
\[
L
= a
- b
\]
and in a list:

1. Here
   $$
   a
   + b
   $$
''');
    expect(find.byType(Math), findsNWidgets(2));
    expect(find.text('•'), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('an equation taller than a line covers no text around it', (
    tester,
  ) async {
    await showAndCopy(tester, r'''
Let \( A = \begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix} \) be a matrix.
''');
    final drawn = tester.getRect(find.byType(Math));
    expect(
      drawn.top,
      greaterThanOrEqualTo(tester.getRect(find.textContaining('Let')).bottom),
    );
    expect(
      drawn.bottom,
      lessThanOrEqualTo(tester.getRect(find.textContaining('be a')).top),
    );
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('prices, tickers and code stay text', (tester) async {
    const prices =
        r'It costs $5 and $10, or $5-$10; see $AAPL/$MSFT. '
        r'Then $5 (US$), and $100 (A$).';
    final copied = await showAndCopy(tester, '$prices\n\nType `\\(x\\)`.');
    expect(find.byType(Math), findsNothing);
    expect(copied, contains(prices));
    expect(copied, contains(r'Type \(x\).'));
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('an equation that is unfinished or cannot be drawn stays text', (
    tester,
  ) async {
    final copied = await showAndCopy(tester, r'''
Unknown \( \foo{x} \) here.

\[ t = \frac{w

Blank \( \)
''');
    expect(find.byType(Math), findsNothing);
    expect(copied, contains(r'Unknown \( \foo{x} \) here.'));
    expect(copied, contains(r't = \frac{w'));
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('an equation wider than the chat shrinks to fit', (tester) async {
    final wide = List.filled(40, 'x').join(' + ');
    await showAndCopy(tester, 'So \\( $wide \\) and\n\n\\[ $wide \\]');
    final chat = tester.getRect(find.byType(ConversationMessages));
    expect(find.byType(Math), findsNWidgets(2));
    for (final math in find.byType(Math).evaluate()) {
      final box = math.renderObject! as RenderBox;
      final drawn = MatrixUtils.transformRect(
        box.getTransformTo(null),
        Offset.zero & box.size,
      );
      expect(box.size.width, greaterThan(chat.width));
      expect(drawn.left, greaterThanOrEqualTo(chat.left));
      expect(drawn.right, lessThanOrEqualTo(chat.right));
    }
    await tester.pumpWidget(const SizedBox());
  });
}
