// The chat's list of turns, and what folds and unfolds in it without moving
// what the reader looks at.
import 'dart:math';

import 'package:flutter/rendering.dart';
import 'package:material_ui/material_ui.dart';

/// The chat's turns, newest first in [itemBuilder]. The list is laid out from
/// its foot up, so a new answer shows by itself; a chat shorter than the panel
/// stands at the panel's top.
///
/// Laid out that way, whatever opens in the list would push what is above it
/// up. So each [ChatFold] in it waits for the end of the frame, when the list
/// knows the height of all that open or close together, and scrolls once by
/// what they move: the line the user pressed ([hold]) stays, or without one
/// the text in the middle of the panel.
class ChatList extends StatefulWidget {
  const ChatList({
    super.key,
    required this.controller,
    required this.itemCount,
    required this.itemBuilder,
    required this.findChildIndexCallback,
    required this.padding,
  });
  final ScrollController controller;
  final int itemCount;
  final NullableIndexedWidgetBuilder itemBuilder;
  final ChildIndexGetter findChildIndexCallback;
  final EdgeInsets padding;

  /// Keeps the line at [pressed] where it is through what its press opens or
  /// closes in the next frame.
  static void hold(BuildContext pressed) =>
      _of(pressed)._hold(_top(pressed.findRenderObject()! as RenderBox));

  static _ChatListState _of(BuildContext context) =>
      context.findAncestorStateOfType<_ChatListState>()!;

  static double _top(RenderBox box) => box.localToGlobal(Offset.zero).dy;

  @override
  State<ChatList> createState() => _ChatListState();
}

class _ChatListState extends State<ChatList> {
  final _changing = <_ChatFoldState>{};
  double? _held;
  bool _waiting = false;

  void _hold(double line) {
    _held = line;
    _settleAfterFrame();
  }

  void _change(_ChatFoldState fold) {
    _changing.add(fold);
    _settleAfterFrame();
  }

  void _settleAfterFrame() {
    if (_waiting) return;
    _waiting = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _waiting = false;
      final folds = _changing.where((fold) => fold._changes).toList();
      final held = _held;
      _changing.clear();
      _held = null;
      if (!mounted || folds.isEmpty) return;
      _keepPlace(folds, held);
      for (final fold in folds) {
        fold._show();
      }
    });
  }

  void _keepPlace(List<_ChatFoldState> folds, double? held) {
    final box = context.findRenderObject()! as RenderBox;
    final room = box.size.height;
    final start = ChatList._top(box);
    final line = held ?? start + room / 2;
    var above = 0.0, below = 0.0;
    for (final fold in folds.where((fold) => fold._placed)) {
      final height = fold._height;
      final top = ChatList._top(fold.context.findRenderObject()! as RenderBox);
      if (fold.widget.open) {
        top < line ? above += height : below += height;
      } else {
        // One that reaches over the line leaves the text before it in place,
        // or the text after it when it began out of sight.
        final over = top + height <= line
            ? height
            : top >= start
            ? 0.0
            : min(height, start + room - top);
        above -= over;
        below -= height - over;
      }
    }
    final position = widget.controller.position;
    final shown = position.viewportDimension;
    final content = position.maxScrollExtent + shown + above + below;
    final willShow = min(content, room);
    // What is below the line pushes it up, and a list that grows down from the
    // panel's top has that much room to take it.
    final to = position.pixels + below - (willShow - shown);
    position.correctBy(
      to.clamp(0.0, max(0.0, content - willShow)) - position.pixels,
    );
  }

  @override
  Widget build(BuildContext context) => Align(
    alignment: Alignment.topCenter,
    child: ListView.builder(
      controller: widget.controller,
      reverse: true,
      shrinkWrap: true,
      padding: widget.padding,
      itemCount: widget.itemCount,
      itemBuilder: widget.itemBuilder,
      findChildIndexCallback: widget.findChildIndexCallback,
    ),
  );
}

/// Shows or hides [child] in a [ChatList], which keeps the reader's place. Its
/// height has to be known first: a child that opens is laid out unseen for one
/// frame, and one that closes stays for one.
class ChatFold extends StatefulWidget {
  const ChatFold({super.key, required this.open, required this.child});
  final bool open;
  final Widget child;
  @override
  State<ChatFold> createState() => _ChatFoldState();
}

class _ChatFoldState extends State<ChatFold> {
  final _child = GlobalKey();
  late bool _shown = widget.open;

  bool get _changes => mounted && widget.open != _shown;
  double get _height =>
      (_child.currentContext!.findRenderObject()! as RenderBox).size.height;

  /// Whether the list lays this turn out. One out of sight that holds a text
  /// selection is only kept, without a place: the list scrolls by its change
  /// itself once it lays the turn out again.
  bool get _placed {
    RenderObject? at = context.findRenderObject();
    while (at != null && at.parentData is! SliverMultiBoxAdaptorParentData) {
      at = at.parent;
    }
    final place = at?.parentData as SliverMultiBoxAdaptorParentData?;
    return place != null && !place.keptAlive;
  }

  void _show() => setState(() => _shown = widget.open);

  @override
  void didUpdateWidget(ChatFold old) {
    super.didUpdateWidget(old);
    if (widget.open != _shown) ChatList._of(context)._change(this);
  }

  @override
  Widget build(BuildContext context) => widget.open || _shown
      ? Offstage(
          offstage: !_shown,
          // Built only where it is laid out: the chat's selection fails on new
          // text in a turn without a place ([_placed]).
          child: LayoutBuilder(key: _child, builder: (_, _) => widget.child),
        )
      : const SizedBox.shrink();
}
