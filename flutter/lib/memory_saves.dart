// The chat's line for each memory the agent saved during a reply, by its
// memory_save tool or by the after-reply check, with Undo to take it back.
import 'package:material_ui/material_ui.dart';

import 'relay_records.dart';
import 'workspace_style.dart';

/// When a memory's value holds, in words, or null when always.
String? memoryCondition(Json memory) {
  final appliesTo = memory['appliesTo'] as String? ?? '';
  final parts = [
    if (appliesTo.isNotEmpty) 'only for $appliesTo',
    if (memory['appliesFrom'] case final String from) 'from $from',
  ];
  return parts.isEmpty ? null : parts.join(', ');
}

/// "Remembered: …", or "Remembered in Arm: …" for a project's, under a reply for
/// each value it saved, with Undo while that value stands. "Undone: …" once it was taken back and an earlier value
/// stands again, "Forgotten: …" once the memory is gone.
class MemorySaves extends StatelessWidget {
  const MemorySaves({
    super.key,
    required this.tools,
    required this.memoryIds,
    required this.versions,
    required this.onUndo,
  });

  /// This reply's tool records.
  final List<ToolRecord> tools;

  /// [ConversationSnapshot.memoryIds] and [ConversationSnapshot.memoryVersions].
  final Set<String> memoryIds;
  final Map<String, String> versions;
  final Future<void> Function(String versionId) onUndo;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final tool in tools)
          if (tool.name == 'memory_save' && tool.status != 'running')
            // A refused save has an error in place of a memory.
            if (tool.output case final Json memory when memory['id'] is String)
              _line(context, memory),
      ],
    );
  }

  Widget _line(BuildContext context, Json memory) {
    final colors = Theme.of(context).colorScheme;
    final version = memory['versionId'] as String?;
    final known = memoryIds.contains(memory['id']);
    // Saves from before values had versions follow their memory.
    final kept = version == null ? known : versions.containsKey(version);
    final condition = memoryCondition(memory);
    final project = memory['projectName'] as String?;
    final state =
        (kept ? 'Remembered' : (known ? 'Undone' : 'Forgotten')) +
        (project == null ? '' : ' in $project');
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
            '$state: ${memory['content']}'
            '${condition == null ? '' : ' ($condition)'}',
            style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant),
          ),
        ),
        if (version != null && versions[version] == 'stands')
          ConfirmDeleteButton(
            text: 'Undo',
            tooltip: 'Take this back. Any earlier value returns.',
            label: 'Take back',
            onConfirmed: () => onUndo(version),
          ),
      ],
    );
  }
}
