import 'dart:math';

import 'package:material_ui/material_ui.dart';

// Android only. The on-screen keyboard slides over the page, as in Chrome,
// and the page keeps its size. Android sends the keyboard's height on every
// frame of its slide, and resizing a page's native web view on each of those
// frames made the window step visibly. Relay's own bar and chat, which are
// cheap to move, follow the keyboard instead.

/// Android only. Gives [child], which sits in a [SafeArea] that keeps its
/// bottom padding, the keyboard's height above that padding as its bottom
/// view inset: how far [KeyboardLift] and the chat sheet move up. The
/// Scaffold around it must not resize for the keyboard.
class KeyboardOverPage extends StatelessWidget {
  const KeyboardOverPage({super.key, required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final data = MediaQuery.of(context);
    return MediaQuery(
      data: data.copyWith(
        viewInsets: data.viewInsets.copyWith(
          bottom: max(0, data.viewInsets.bottom - data.viewPadding.bottom),
        ),
      ),
      child: child,
    );
  }
}

/// Moves [child] up by the keyboard's height that [KeyboardOverPage] gives,
/// without laying anything out again.
class KeyboardLift extends StatelessWidget {
  const KeyboardLift({super.key, required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) => Transform.translate(
    offset: Offset(0, -MediaQuery.viewInsetsOf(context).bottom),
    child: child,
  );
}
