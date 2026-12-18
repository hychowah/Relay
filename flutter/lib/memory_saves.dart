// The chat's line for each memory the agent saved during a reply, by its
// memory_save tool or by the after-reply check, with Undo to forget it.
import 'package:material_ui/material_ui.dart';

import 'relay_records.dart';
import 'workspace_style.dart';

/// The saves in [tools]: finished memory_save records whose result is a
/// memory, not a refusal, with the memory each saved.
List<(ToolRecord, Json)> savedMemories(List<ToolRecord> tools) => [
  for (final tool in tools)
    if (tool.name == 'memory_save' && tool.status != 'running')
      if (tool.output case final Json memory when memory['id'] is String)
        (tool, memory),
];

/// The ids of the newest save of each memory in a conversation's [tools]. A
/// later save of the same key keeps the memory's id and replaces its text, so
/// only the newest save's line may forget it.
Set<String> newestMemorySaves(List<ToolRecord> tools) => {
  for (final (tool, memory) in savedMemories(tools))
    memory['id'] as String: tool.id!,
}.values.toSet();

/// "Remembered: …" under a reply for each memory it saved, with Undo on the
/// newest save while the memory is kept, and "Forgotten: …" once it is gone
/// (by Undo, the Memory dialog or another device).
class MemorySaves extends StatelessWidget {
  const MemorySaves({
    super.key,
    required this.tools,
    required this.newest,
    required this.memoryIds,
    required this.onForget,
  });

  /// This reply's tool records.
  final List<ToolRecord> tools;

  /// [newestMemorySaves] of the whole conversation.
  final Set<String> newest;
  final Set<String> memoryIds;
  final Future<void> Function(String id) onForget;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final (tool, memory) in savedMemories(tools))
          _line(
            context,
            memory,
            kept: memoryIds.contains(memory['id']),
            undo: newest.contains(tool.id),
          ),
      ],
    );
  }

  Widget _line(
    BuildContext context,
    Json memory, {
    required bool kept,
    required bool undo,
  }) {
    final colors = Theme.of(context).colorScheme;
    return Row(
      children: [
        Icon(
          kept ? Icons.bookmark_added_outlined : Icons.bookmark_remove_outlined,
          size: 16,
          color: colors.onSurfaceVariant,
        ),
        const SizedBox(width: 8),
        Expanded(
          child: Text(
            '${kept ? 'Remembered' : 'Forgotten'}: ${memory['content']}',
            style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant),
          ),
        ),
        if (kept && undo)
          ConfirmDeleteButton(
            text: 'Undo',
            tooltip: 'Forget this memory',
            label: 'Forget',
            onConfirmed: () => onForget(memory['id'] as String),
          ),
      ],
    );
  }
}
