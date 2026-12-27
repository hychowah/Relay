// The chat's line for each memory the agent saved during a reply, by its
// memory_save tool or by the after-reply check, with Undo to take it back and
// then Forget for good to delete what Relay still keeps of it.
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
/// each value it saved, with Undo while that value stands. "Undone: …" once it was taken back, with a bin to
/// forget it for good while Relay keeps it privately, and "Forgotten: …" once
/// it is gone. Each state has an icon and a colour of its own.
class MemorySaves extends StatelessWidget {
  const MemorySaves({
    super.key,
    required this.tools,
    required this.memoryIds,
    required this.versions,
    required this.undone,
    required this.onUndo,
    required this.onForget,
  });

  /// This reply's tool records.
  final List<ToolRecord> tools;

  /// [ConversationSnapshot.memoryIds], [ConversationSnapshot.memoryVersions]
  /// and [ConversationSnapshot.undoneVersions].
  final Set<String> memoryIds;
  final Map<String, String> versions;
  final Set<String> undone;
  final Future<void> Function(String versionId) onUndo, onForget;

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
    final keptPrivately = undone.contains(version);
    final (word, icon, color) = kept
        ? ('Remembered', Icons.bookmark_added_outlined, colors.primary)
        : keptPrivately || (known && memory['forgotten'] != true)
        ? ('Undone', Icons.undo, colors.tertiary)
        : (
            'Forgotten',
            Icons.bookmark_remove_outlined,
            colors.onSurfaceVariant,
          );
    final state = word + (project == null ? '' : ' in $project');
    return Row(
      children: [
        Icon(icon, size: 16, color: color),
        const SizedBox(width: 8),
        Expanded(
          child: Text(
            '$state: ${memory['content']}'
            '${condition == null ? '' : ' ($condition)'}',
            style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant),
          ),
        ),
        if (version != null && versions[version] == 'stands')
          // Keys, or an armed Undo would turn into an armed Forget for good.
          ConfirmDeleteButton(
            key: ValueKey('undo $version'),
            text: 'Undo',
            tooltip: 'Take this back. Any earlier value returns.',
            label: 'Take back',
            onConfirmed: () => onUndo(version),
          )
        else if (version != null && keptPrivately)
          ConfirmDeleteButton(
            key: ValueKey('forget $version'),
            tooltip:
                'Forget for good. Relay still keeps this privately, for tests.',
            label: 'Forget for good',
            onConfirmed: () => onForget(version),
          ),
      ],
    );
  }
}
