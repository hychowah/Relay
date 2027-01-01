// What the user can do with an answer, and how a turn without a whole answer
// ended.
import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'chat_list.dart';
import 'projects.dart';
import 'relay_records.dart';
import 'response_turns.dart';
import 'workspace.dart';
import 'workspace_style.dart';

/// Sends a turn's question once more, or [whyNot] says what stands in the way
/// for good. While neither is given, it waits for the running reply.
typedef AskAgain = ({VoidCallback? send, String? whyNot});

/// The row under an answer: copy it, mark it as wrong, ask again, the project
/// it is about, and when it came. A mark is for review: it changes no memory.
class AnswerFoot extends StatefulWidget {
  const AnswerFoot({
    super.key,
    required this.workspace,
    required this.turn,
    required this.wrong,
    required this.again,
    required this.say,
  });

  /// How far the row starts left of the text above it, so that its first icon,
  /// not that icon's button, lines up with the text.
  static const inset = 8.0;

  final Workspace workspace;
  final ResponseTurn turn;

  /// What was wrong, perhaps empty; null while the answer is not marked.
  final String? wrong;

  /// Null where the turn offers it elsewhere, or has no question.
  final AskAgain? again;

  /// Shows a short notice above the message box.
  final ValueChanged<String> say;
  @override
  State<AnswerFoot> createState() => _AnswerFootState();
}

class _AnswerFootState extends State<AnswerFoot>
    with AutomaticKeepAliveClientMixin {
  final _note = TextEditingController(), _field = FocusNode();
  final _form = GlobalKey();
  final _inside = FocusNode(canRequestFocus: false, skipTraversal: true);
  bool _asking = false;
  Timer? _copied;
  Workspace get w => widget.workspace;

  /// What the user typed in the form stays while its turn is out of sight.
  @override
  bool get wantKeepAlive => _asking;

  @override
  void dispose() {
    _copied?.cancel();
    _note.dispose();
    _field.dispose();
    _inside.dispose();
    super.dispose();
  }

  Future<void> _copy(String answer) async {
    await Clipboard.setData(ClipboardData(text: answer));
    if (!mounted) return;
    _copied?.cancel();
    setState(() {
      _copied = Timer(const Duration(milliseconds: 1600), () {
        setState(() => _copied = null);
      });
    });
  }

  void _ask(bool asking) {
    ChatList.hold(context);
    setState(() => _asking = asking);
    updateKeepAlive();
    if (!asking) {
      // The keyboard goes back to the panel, where Esc stops a reply.
      if (_inside.hasFocus) Focus.of(context).requestFocus();
      return;
    }
    // The list shows the form a frame after it has measured it.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        final form = _form.currentContext;
        if (!mounted || form == null) return;
        // Down to the form's buttons, before the field has the keyboard,
        // or its own scroll to the cursor would replace this one.
        Scrollable.ensureVisible(
          form,
          alignmentPolicy: ScrollPositionAlignmentPolicy.keepVisibleAtEnd,
        );
        _field.requestFocus();
      });
    });
  }

  Future<bool> _change(
    Future<void> Function(String conversation) change,
  ) async {
    final conversation = w.conversationId;
    if (conversation == null) return false;
    try {
      await change(conversation);
      await w.refresh();
      return true;
    } catch (e) {
      w.error = e.toString();
      w.changed();
      return false;
    }
  }

  Future<void> _mark(String answer) async {
    final note = _note.text.trim();
    if (await _change((id) => w.api.markWrong(id, answer, note)) && mounted) {
      _note.clear();
      _ask(false);
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final theme = Theme.of(context);
    final muted = theme.colorScheme.onSurfaceVariant;
    final answer = widget.turn.answer, run = widget.turn.run;
    final id = answer?.id, wrong = widget.wrong, again = widget.again;
    final came = DateTime.tryParse(answer?.createdAt ?? '')?.toLocal();
    final height = pressHeight(theme, 32);
    Widget icon(
      String tooltip,
      IconData icon,
      VoidCallback? onPressed, {
      Color? color,
    }) => IconButton(
      tooltip: tooltip,
      style: IconButton.styleFrom(
        fixedSize: Size.square(height),
        minimumSize: Size.square(height),
        padding: EdgeInsets.zero,
        visualDensity: VisualDensity.standard,
        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
        foregroundColor: muted,
        disabledForegroundColor: color,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
      ),
      icon: Icon(icon, size: 16),
      onPressed: onPressed,
    );
    return SelectionContainer.disabled(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Row(
                  children: [
                    if (answer != null)
                      icon(
                        _copied == null ? 'Copy answer' : 'Copied',
                        _copied == null ? Icons.copy : Icons.check,
                        () => _copy(widget.turn.replyText),
                      ),
                    if (id != null)
                      wrong == null
                          ? icon(
                              'This was wrong',
                              Icons.thumb_down_outlined,
                              () => _ask(!_asking),
                            )
                          : icon(
                              'Marked as wrong',
                              Icons.thumb_down,
                              null,
                              color: theme.colorScheme.onSurface,
                            ),
                    if (again != null)
                      icon(
                        again.whyNot ?? 'Ask again',
                        Icons.refresh,
                        again.send,
                      ),
                    if (run != null && run.placed)
                      Flexible(child: ReplyProject(w, run, widget.say)),
                  ],
                ),
              ),
              if (came != null)
                Text(
                  TimeOfDay.fromDateTime(came).format(context),
                  style: TextStyle(fontSize: 12, color: muted),
                ),
            ],
          ),
          if (id != null)
            ChatFold(
              open: _asking && wrong == null,
              child: Padding(
                padding: const EdgeInsets.only(left: AnswerFoot.inset),
                child: _question(theme, id),
              ),
            ),
          if (id != null && wrong != null)
            Padding(
              padding: const EdgeInsets.only(left: AnswerFoot.inset),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      wrong.isEmpty
                          ? 'Marked as wrong'
                          : 'Marked as wrong: $wrong',
                      style: TextStyle(fontSize: 13, color: muted),
                    ),
                  ),
                  TextButton(
                    onPressed: () =>
                        _change((chat) => w.api.unmarkWrong(chat, id)),
                    child: const Text('Undo'),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }

  Widget _question(ThemeData theme, String answer) {
    final colors = theme.colorScheme;
    final height = pressHeight(theme, 36);
    final shape = RoundedRectangleBorder(
      borderRadius: BorderRadius.circular(8),
    );
    OutlineInputBorder edge(Color color) => OutlineInputBorder(
      borderRadius: BorderRadius.circular(8),
      borderSide: BorderSide(color: color),
    );
    return CallbackShortcuts(
      bindings: {
        // While the input method composes, Esc is its own.
        if (_asking)
          const SingleActivator(LogicalKeyboardKey.escape): () {
            if (!_note.value.composing.isValid) _ask(false);
          },
      },
      child: Focus(
        focusNode: _inside,
        child: Container(
          key: _form,
          margin: const EdgeInsets.only(top: 4),
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(
            border: Border.all(color: colors.outlineVariant),
            borderRadius: BorderRadius.circular(12),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text.rich(
                TextSpan(
                  text: 'What was wrong? ',
                  style: const TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w500,
                  ),
                  children: [
                    TextSpan(
                      text: 'Optional',
                      style: TextStyle(
                        fontWeight: FontWeight.w400,
                        color: colors.onSurfaceVariant,
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 6),
              Semantics(
                label: 'What was wrong? Optional',
                child: TextField(
                  controller: _note,
                  focusNode: _field,
                  // Wraps a long note, and Enter still marks.
                  keyboardType: TextInputType.text,
                  textInputAction: TextInputAction.done,
                  minLines: 1,
                  maxLines: 5,
                  style: const TextStyle(fontSize: 13, letterSpacing: 0),
                  decoration: InputDecoration(
                    fillColor: colors.surfaceContainerLowest,
                    contentPadding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 10,
                    ),
                    enabledBorder: edge(colors.secondary),
                    focusedBorder: edge(colors.primary),
                  ),
                  // The field keeps the keyboard: a mark can fail.
                  onEditingComplete: () => _mark(answer),
                ),
              ),
              const SizedBox(height: 8),
              Text(
                'Relay keeps this answer and what it was given privately. To '
                'review it on a computer: Workspace menu, Test cases. Your '
                'memories stay as they are. To correct one, say so in the chat.',
                style: TextStyle(
                  fontSize: 12,
                  height: 18 / 12,
                  color: colors.onSurfaceVariant,
                ),
              ),
              const SizedBox(height: 10),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  FilledButton(
                    onPressed: () => _mark(answer),
                    style: FilledButton.styleFrom(
                      minimumSize: Size(0, height),
                      padding: const EdgeInsets.symmetric(horizontal: 14),
                      visualDensity: VisualDensity.standard,
                      shape: shape,
                    ),
                    child: const Text('Mark as wrong'),
                  ),
                  TextButton(
                    onPressed: () => _ask(false),
                    style: TextButton.styleFrom(
                      foregroundColor: colors.onSurface,
                      minimumSize: Size(0, height),
                      padding: const EdgeInsets.symmetric(horizontal: 12),
                      visualDensity: VisualDensity.standard,
                      shape: shape,
                    ),
                    child: const Text('Cancel'),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Says that [run] ended without its whole answer, or nothing for one that
/// runs or is done. [again] is null for a run that a later one followed.
class TurnEnding extends StatelessWidget {
  const TurnEnding(this.run, this.again, {super.key});
  final ConversationRun run;
  final AskAgain? again;

  @override
  Widget build(BuildContext context) => switch (run.status) {
    'cancelled' => _line(context, 'You stopped this answer.'),
    'interrupted' => _line(context, 'This answer was interrupted.'),
    'failed' => _failed(context),
    _ => const SizedBox.shrink(),
  };

  Widget _line(BuildContext context, String words) {
    final theme = Theme.of(context);
    return Row(
      children: [
        Expanded(
          child: Text(
            words,
            style: TextStyle(
              fontSize: 13,
              color: theme.colorScheme.onSurfaceVariant,
            ),
          ),
        ),
        if (again case final again?)
          _explained(
            again,
            TextButton(
              onPressed: again.send,
              style: TextButton.styleFrom(
                minimumSize: Size(0, pressHeight(theme, 32)),
                padding: const EdgeInsets.symmetric(horizontal: 10),
                visualDensity: VisualDensity.standard,
              ),
              child: const Text('Try again'),
            ),
          ),
      ],
    );
  }

  Widget _failed(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    return Semantics(
      liveRegion: true,
      child: Container(
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          color: colors.errorContainer,
          borderRadius: BorderRadius.circular(12),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'Relay could not finish this answer',
              style: TextStyle(
                fontSize: 14,
                fontWeight: FontWeight.w600,
                color: colors.onSurface,
              ),
            ),
            const SizedBox(height: 2),
            Text(
              run.error ?? 'Relay did not record why.',
              style: TextStyle(
                fontSize: 13,
                height: 20 / 13,
                color: colors.onSurface,
              ),
            ),
            if (again case final again?) ...[
              const SizedBox(height: 12),
              _explained(
                again,
                FilledButton(
                  onPressed: again.send,
                  style: FilledButton.styleFrom(
                    backgroundColor: colors.onSurface,
                    foregroundColor: colors.surface,
                    minimumSize: Size(0, pressHeight(theme, 36)),
                    padding: const EdgeInsets.symmetric(horizontal: 14),
                    visualDensity: VisualDensity.standard,
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(8),
                    ),
                  ),
                  child: const Text('Try again'),
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }

  Widget _explained(AskAgain again, Widget button) =>
      SelectionContainer.disabled(
        child: switch (again.whyNot) {
          final why? => Tooltip(message: why, child: button),
          null => button,
        },
      );
}
