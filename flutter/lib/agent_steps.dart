// What Relay did in a reply, as steps in words above its answer. Each opens
// to what it was given and got back, and all of them fold into one line.
import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'projects.dart' show projectIcon;
import 'response_turns.dart';
import 'step_words.dart';
import 'tab_icon.dart';

/// Which turns hide their steps and which steps are open, kept while the chat
/// is closed but not across restarts. A turn follows the last [hideAll],
/// until the user folds or unfolds that turn itself.
class StepFolds extends ChangeNotifier {
  bool _allHidden = false;
  final _differing = <String>{};
  final _open = <String>{};

  /// Whether the turns hide their steps, apart from those folded by hand.
  bool get allHidden => _allHidden;

  /// Hides the steps of every turn, old and new, or shows them.
  void hideAll(bool hidden) {
    _allHidden = hidden;
    _differing.clear();
    notifyListeners();
  }

  bool turnHidden(String turn) => _allHidden != _differing.contains(turn);

  void toggleTurn(String turn) {
    if (!_differing.remove(turn)) _differing.add(turn);
    notifyListeners();
  }

  bool stepOpen(String step) => _open.contains(step);

  void openSteps(Iterable<String> steps, bool open) {
    open ? _open.addAll(steps) : _open.removeAll(steps);
    notifyListeners();
  }
}

/// The steps of [turn], under a line that counts them.
class AgentSteps extends StatelessWidget {
  const AgentSteps(
    this.turn,
    this.names,
    this.folds, {
    super.key,
    required this.appIcon,
  });
  final ResponseTurn turn;
  final StepNames names;
  final StepFolds folds;

  /// The app's own icon, null where it has none.
  final Uint8List? Function(String appId) appIcon;

  @override
  Widget build(BuildContext context) {
    final steps = [
      for (final step in turn.steps) (step, describeStep(step, names)),
    ];
    final ids = [for (final step in turn.steps) step.id];
    final colors = Theme.of(context).colorScheme;
    final muted = colors.onSurfaceVariant;
    return ListenableBuilder(
      listenable: folds,
      builder: (context, _) {
        final hidden = folds.turnHidden(turn.id);
        final allOpen = ids.every(folds.stepOpen);
        final working = turn.steps.any((s) => s.status == StepStatus.running);
        return DefaultTextStyle.merge(
          style: TextStyle(fontSize: 13, height: 20 / 13, color: muted),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              // Its words are not the reply's, so a selection passes over it.
              SelectionContainer.disabled(
                child: Wrap(
                  spacing: 12,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    _Press(
                      expanded: !hidden,
                      onTap: () => folds.toggleTurn(turn.id),
                      builder: (underline) => Row(
                        mainAxisSize: MainAxisSize.min,
                        spacing: 6,
                        children: [
                          Flexible(
                            child: Text(
                              _summary(steps, working),
                              style: underline,
                            ),
                          ),
                          if (hidden && working) const _Spinner(),
                          Icon(
                            hidden ? Icons.expand_more : Icons.expand_less,
                            size: 16,
                            color: muted,
                          ),
                        ],
                      ),
                    ),
                    if (!hidden)
                      _Press(
                        onTap: () => folds.openSteps(ids, !allOpen),
                        builder: (underline) => Text(
                          allOpen ? 'Close all' : 'Open all',
                          style: underline.copyWith(fontSize: 12),
                        ),
                      ),
                  ],
                ),
              ),
              _Unfold(
                open: !hidden,
                child: Padding(
                  padding: const EdgeInsets.only(top: 8),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      for (final (index, (step, words)) in steps.indexed)
                        _Step(
                          step,
                          words,
                          key: ValueKey(step.id),
                          icon: switch (words.appId) {
                            final id? => appIcon(id),
                            null => null,
                          },
                          last: index == steps.length - 1,
                          open: folds.stepOpen(step.id),
                          onToggle: () => folds.openSteps([
                            step.id,
                          ], !folds.stepOpen(step.id)),
                        ),
                    ],
                  ),
                ),
              ),
            ],
          ),
        );
      },
    );
  }

  static String _summary(List<(TurnStep, StepWords)> steps, bool working) {
    if (working) return 'Step ${steps.length}';
    final problems = steps.where((s) => s.$2.problem).toList();
    final failed = problems.every((s) => s.$1.status == StepStatus.failed);
    return [
      '${steps.length} ${steps.length == 1 ? 'step' : 'steps'}',
      if (problems.isNotEmpty)
        '${problems.length} ${failed ? 'failed' : 'with a problem'}',
    ].join(', ');
  }
}

/// Relay works but no step runs: it thinks, or writes its answer.
class RelayWorking extends StatelessWidget {
  const RelayWorking(this.label, {super.key});
  final String label;

  @override
  Widget build(BuildContext context) => Semantics(
    liveRegion: true,
    child: Row(
      spacing: 8,
      children: [
        const _Spinner(),
        Text(
          label,
          style: TextStyle(
            fontSize: 13,
            height: 20 / 13,
            color: Theme.of(context).colorScheme.onSurfaceVariant,
          ),
        ),
      ],
    ),
  );
}

class _Step extends StatelessWidget {
  const _Step(
    this.step,
    this.words, {
    super.key,
    required this.icon,
    required this.last,
    required this.open,
    required this.onToggle,
  });
  final TurnStep step;
  final StepWords words;
  final Uint8List? icon;
  final bool last, open;
  final VoidCallback onToggle;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Stack(
      children: [
        // The line that joins this step's icon to the next one's.
        if (!last)
          Positioned(
            left: 10.5,
            top: 26,
            bottom: 4,
            width: 1,
            child: ColoredBox(color: colors.outlineVariant),
          ),
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            ExcludeSemantics(child: _icon(colors)),
            const SizedBox(width: 10),
            Expanded(
              child: Padding(
                padding: const EdgeInsets.only(top: 1, bottom: 10),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    _Press(
                      expanded: open,
                      onTap: onToggle,
                      builder: (underline) => Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Row(
                            spacing: 8,
                            children: [
                              Flexible(
                                child: Text.rich(
                                  TextSpan(
                                    text: '${words.verb} ',
                                    children: [
                                      TextSpan(
                                        text: words.object,
                                        style: const TextStyle(
                                          fontWeight: FontWeight.w600,
                                        ),
                                      ),
                                    ],
                                  ),
                                  style: underline.copyWith(
                                    color: colors.onSurface,
                                  ),
                                ),
                              ),
                              if (step.status == StepStatus.running)
                                const _Spinner(),
                            ],
                          ),
                          Text(
                            words.result,
                            style: TextStyle(
                              color: words.problem ? colors.error : null,
                            ),
                          ),
                        ],
                      ),
                    ),
                    _Unfold(open: open, child: _Facts(step, words.facts)),
                  ],
                ),
              ),
            ),
          ],
        ),
      ],
    );
  }

  /// An app's own icon stands alone, in its own colours; Relay's stand in a
  /// square.
  Widget _icon(ColorScheme colors) => SizedBox.square(
    dimension: 22,
    child: icon != null
        ? OwnIcon(
            icon,
            size: 22,
            color: colors.primary,
            fallback: Icons.grid_view_rounded,
          )
        : DecoratedBox(
            decoration: BoxDecoration(
              color: colors.secondaryContainer,
              borderRadius: BorderRadius.circular(6),
            ),
            child: Icon(
              switch (words.kind) {
                StepKind.app => Icons.grid_view_rounded,
                StepKind.web => Icons.language,
                StepKind.files => Icons.folder_outlined,
                StepKind.memory => Icons.bookmark_outline,
                StepKind.project => projectIcon,
                StepKind.chats => Icons.chat_bubble_outline,
                StepKind.other => Icons.build_outlined,
              },
              size: 14,
              color: colors.primary,
            ),
          ),
  );
}

/// What the step was given and got back, and its whole record to copy.
class _Facts extends StatefulWidget {
  const _Facts(this.step, this.facts);
  final TurnStep step;
  final List<(String, String)> facts;
  @override
  State<_Facts> createState() => _FactsState();
}

class _FactsState extends State<_Facts> {
  Timer? _copied;

  @override
  void dispose() {
    _copied?.cancel();
    super.dispose();
  }

  Future<void> _copy() async {
    final tool = widget.step.tool;
    await Clipboard.setData(
      ClipboardData(
        text: const JsonEncoder.withIndent('  ').convert({
          if (tool != null) ...{
            'tool': tool.name,
            'input': tool.input,
            'progress': tool.progress,
            'result': tool.output,
          },
          if (widget.step.command case final command?) 'view': command.json,
        }),
      ),
    );
    if (!mounted) return;
    _copied?.cancel();
    setState(() {
      _copied = Timer(const Duration(milliseconds: 1600), () {
        setState(() => _copied = null);
      });
    });
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Container(
      margin: const EdgeInsets.only(top: 8),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        color: colors.surfaceContainerHighest,
        borderRadius: BorderRadius.circular(8),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        spacing: 4,
        children: [
          for (final (name, value) in widget.facts)
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              spacing: 12,
              children: [
                SizedBox(width: 84, child: Text(name)),
                Expanded(
                  child: Text(value, style: TextStyle(color: colors.onSurface)),
                ),
              ],
            ),
          SelectionContainer.disabled(
            child: _Press(
              onTap: _copy,
              builder: (underline) => Text(
                _copied == null ? 'Copy raw data' : 'Copied',
                style: underline.copyWith(
                  fontWeight: FontWeight.w500,
                  color: colors.primary,
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// Words that act on a press, underlined under the mouse. [expanded] tells a
/// screen reader whether what they open shows.
class _Press extends StatefulWidget {
  const _Press({required this.onTap, required this.builder, this.expanded});
  final VoidCallback onTap;
  final Widget Function(TextStyle underline) builder;
  final bool? expanded;
  @override
  State<_Press> createState() => _PressState();
}

class _PressState extends State<_Press> {
  bool _hovered = false;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final touch = theme.platform == TargetPlatform.android;
    return Semantics(
      button: true,
      expanded: widget.expanded,
      child: InkWell(
        onTap: widget.onTap,
        onHover: (hovered) => setState(() => _hovered = hovered),
        borderRadius: BorderRadius.circular(4),
        hoverColor: Colors.transparent,
        focusColor: theme.colorScheme.primary.withValues(alpha: .2),
        child: ConstrainedBox(
          constraints: BoxConstraints(minHeight: touch ? 44 : 24),
          child: Align(
            alignment: AlignmentDirectional.centerStart,
            widthFactor: 1,
            heightFactor: 1,
            child: widget.builder(
              TextStyle(
                decoration: _hovered ? TextDecoration.underline : null,
                decorationColor: theme.colorScheme.onSurfaceVariant,
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// A turning ring, still where the user asked for less motion.
class _Spinner extends StatelessWidget {
  const _Spinner();
  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return SizedBox.square(
      dimension: 14,
      child: CircularProgressIndicator(
        value: MediaQuery.disableAnimationsOf(context) ? .25 : null,
        strokeWidth: 2,
        color: colors.primary,
        backgroundColor: colors.outlineVariant,
        semanticsLabel: 'Running',
      ),
    );
  }
}

/// Shows or hides [child] below what the user pressed, which stays where it
/// is. The chat's list is laid out from its foot up, so without this the
/// pressed line would jump up by the height of what opens below it: the list
/// scrolls by that height in the same frame. To know it, an opening child is
/// first laid out unseen for one frame; a closing one stays for one.
class _Unfold extends StatefulWidget {
  const _Unfold({required this.open, required this.child});
  final bool open;
  final Widget child;
  @override
  State<_Unfold> createState() => _UnfoldState();
}

class _UnfoldState extends State<_Unfold> {
  final _child = GlobalKey();
  late bool _shown = widget.open;

  @override
  void didUpdateWidget(_Unfold old) {
    super.didUpdateWidget(old);
    if (widget.open == old.open) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || widget.open == _shown) return;
      final height = _child.currentContext?.size?.height ?? 0;
      _keepPlace(widget.open ? height : -height);
      setState(() => _shown = widget.open);
    });
  }

  void _keepPlace(double grown) {
    final position = Scrollable.maybeOf(context)?.position;
    if (position == null) return;
    // A chat shorter than the panel stands at its top and grows down.
    final free = ChatRoom.of(context) - position.viewportDimension;
    final by = grown > 0 ? max(0.0, grown - max(0.0, free)) : grown;
    position.correctBy(max(-position.pixels, by));
  }

  @override
  Widget build(BuildContext context) {
    if (!widget.open && !_shown) return const SizedBox.shrink();
    final child = KeyedSubtree(key: _child, child: widget.child);
    return Offstage(offstage: !_shown, child: child);
  }
}

/// The height the chat's messages can take, which a short chat does not fill.
class ChatRoom extends InheritedWidget {
  const ChatRoom({super.key, required this.height, required super.child});
  final double height;

  static double of(BuildContext context) =>
      context.getInheritedWidgetOfExactType<ChatRoom>()?.height ?? 0;

  // Read at a press, so nothing redraws for it.
  @override
  bool updateShouldNotify(ChatRoom old) => false;
}
