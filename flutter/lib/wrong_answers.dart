// "This was wrong" under an answer: a mark for review. It changes no memory.
import 'package:material_ui/material_ui.dart';

import 'workspace.dart';
import 'workspace_dialogs.dart';
import 'workspace_style.dart';

/// The button that marks [answer] as wrong, or its mark, with Undo.
class WrongAnswer extends StatelessWidget {
  const WrongAnswer({
    super.key,
    required this.workspace,
    required this.answer,
    this.note,
  });
  final Workspace workspace;

  /// The answer's message id.
  final String answer;

  /// What was wrong, perhaps empty; null while the answer is not marked.
  final String? note;

  Future<void> _change(
    Future<void> Function(String conversation) change,
  ) async {
    final conversation = workspace.conversationId;
    if (conversation == null) return;
    try {
      await change(conversation);
      await workspace.refresh();
    } catch (e) {
      workspace.error = e.toString();
      workspace.changed();
    }
  }

  Future<void> _ask(BuildContext context) async {
    final note = await showWorkspaceDialog<String>(
      context: context,
      builder: (_) => const _WrongAnswerDialog(),
    );
    if (note == null) return;
    await _change((id) => workspace.api.markWrong(id, answer, note));
  }

  @override
  Widget build(BuildContext context) {
    final color = Theme.of(context).colorScheme.onSurfaceVariant;
    final note = this.note;
    if (note == null) {
      return Align(
        alignment: Alignment.centerLeft,
        child: IconButton(
          tooltip: 'This was wrong',
          visualDensity: VisualDensity.compact,
          icon: Icon(Icons.thumb_down_outlined, size: 16, color: color),
          onPressed: () => _ask(context),
        ),
      );
    }
    return Row(
      children: [
        Icon(Icons.thumb_down, size: 16, color: color),
        const SizedBox(width: 8),
        Expanded(
          child: Text(
            note.isEmpty ? 'Marked as wrong' : 'Marked as wrong: $note',
            style: TextStyle(fontSize: 12, color: color),
          ),
        ),
        TextButton(
          onPressed: () =>
              _change((id) => workspace.api.unmarkWrong(id, answer)),
          child: const Text('Undo'),
        ),
      ],
    );
  }
}

class _WrongAnswerDialog extends StatefulWidget {
  const _WrongAnswerDialog();
  @override
  State<_WrongAnswerDialog> createState() => _WrongAnswerDialogState();
}

class _WrongAnswerDialogState extends State<_WrongAnswerDialog> {
  final note = TextEditingController();
  @override
  void dispose() {
    note.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => WorkspaceDialog(
    title: 'This was wrong',
    actions: [
      FilledButton(
        onPressed: () => Navigator.pop(context, note.text.trim()),
        child: const Text('Mark as wrong'),
      ),
    ],
    child: Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 16,
      children: [
        const Text(
          'Relay keeps this answer privately, with what the agent was given. To review it as a test case, on a computer: workspace menu, Test cases. No memory changes. To correct one, say so in the chat.',
        ),
        TextField(
          controller: note,
          autofocus: true,
          minLines: 2,
          maxLines: 5,
          decoration: const InputDecoration(
            labelText: 'What was wrong? (optional)',
          ),
        ),
      ],
    ),
  );
}
