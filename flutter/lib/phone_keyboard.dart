import 'dart:math';

import 'package:material_ui/material_ui.dart';

// Android only. The on-screen keyboard slides over the page, as in Chrome,
// and the page keeps its size. Android sends the keyboard's height on every
// frame of its slide, and resizing a page's native web view on each of those
// frames made the window step visibly. Relay's own bar and chat, which are
// cheap to move, follow the keyboard instead, but only for Relay's own text
// fields: for a field in the page they stay under the keyboard, as Chrome's
// bottom bar does, so they never cover the page's field above it.

/// Android only. Gives [child], which sits in a [SafeArea] that keeps its
/// bottom padding, the keyboard's height above that padding as its bottom
/// view inset while one of Relay's text fields has the focus, and none
/// otherwise: how far [KeyboardLift] and the chat sheet move up. The
/// Scaffold around it must not resize for the keyboard.
class KeyboardOverPage extends StatefulWidget {
  const KeyboardOverPage({super.key, required this.child});
  final Widget child;

  @override
  State<KeyboardOverPage> createState() => _KeyboardOverPageState();
}

class _KeyboardOverPageState extends State<KeyboardOverPage> {
  // Read when the focus moves, since a build can come while the focused
  // field is being removed.
  bool _relayField = false;

  @override
  void initState() {
    super.initState();
    FocusManager.instance.addListener(_focusChanged);
  }

  @override
  void dispose() {
    FocusManager.instance.removeListener(_focusChanged);
    super.dispose();
  }

  void _focusChanged() {
    final focused = FocusManager.instance.primaryFocus?.context;
    final relayField =
        focused != null &&
        focused.mounted &&
        focused.findAncestorStateOfType<EditableTextState>() != null;
    if (relayField != _relayField) setState(() => _relayField = relayField);
  }

  @override
  Widget build(BuildContext context) {
    final data = MediaQuery.of(context);
    return MediaQuery(
      data: data.copyWith(
        viewInsets: data.viewInsets.copyWith(
          bottom: _relayField
              ? max(0, data.viewInsets.bottom - data.viewPadding.bottom)
              : 0,
        ),
      ),
      child: widget.child,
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
