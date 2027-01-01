// Inferred changes wait under the reply that proposed them. A review keeps
// exactly the proposals the user opened, even if another device changes them.
import 'package:material_ui/material_ui.dart';

import 'memory_saves.dart';
import 'relay_api.dart';
import 'workspace_dialogs.dart';
import 'workspace_style.dart';

class MemoryRewrites extends StatefulWidget {
  const MemoryRewrites({
    super.key,
    required this.api,
    required this.refresh,
    required this.changes,
  });

  final RelayApi api;
  final Future<void> Function() refresh;
  final List<Json> changes;

  @override
  State<MemoryRewrites> createState() => _MemoryRewritesState();
}

String _label(Json item) {
  final value = item['proposed'] as Json;
  final condition = memoryCondition({...value, 'appliesTo': item['appliesTo']});
  return [
    item['owner'],
    item['key'],
    ?condition,
    if (value['open'] == true) 'Undecided',
  ].join(' · ');
}

class _MemoryRewritesState extends State<MemoryRewrites> {
  bool waiting = false;
  Future<void> decide({bool? approve}) async {
    final api = widget.api, refresh = widget.refresh;
    final messenger = ScaffoldMessenger.of(context);
    final shown = widget.changes;
    var changes = shown;
    if (approve == null) {
      final choice =
          await showWorkspaceDialog<({bool approve, List<Json> changes})>(
            context: context,
            builder: (_) => _Review(shown),
          );
      if (choice == null) return;
      approve = choice.approve;
      changes = choice.changes;
    }
    // A poll can remove the card while the review dialog is still open.
    if (mounted) setState(() => waiting = true);
    try {
      await api.reviewMemories(changes.first['runId'], [
        for (final item in changes)
          {
            'proposalId': item['proposalId'],
            if (item.containsKey('content')) 'content': item['content'],
          },
      ], approve: approve);
    } catch (e) {
      if (messenger.mounted) {
        messenger.showSnackBar(SnackBar(content: Text(e.toString())));
      }
    } finally {
      await refresh();
      if (mounted) setState(() => waiting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final changes = widget.changes;
    if (changes.isEmpty) return const SizedBox.shrink();
    final theme = Theme.of(context), colors = theme.colorScheme;
    final one = changes.length == 1;
    return Container(
      margin: const EdgeInsets.symmetric(vertical: 8),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        border: Border.all(color: colors.outlineVariant),
        borderRadius: BorderRadius.circular(12),
        color: colors.primary.withValues(alpha: .06),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 8,
        children: [
          Text(
            one ? 'Update this memory?' : 'Update ${changes.length} memories?',
            style: theme.textTheme.titleSmall,
          ),
          for (final item in changes)
            Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(_label(item), style: theme.textTheme.bodySmall),
                Text(item['proposed']['content']),
              ],
            ),
          Wrap(
            spacing: 4,
            children: [
              TextButton(
                onPressed: waiting ? null : decide,
                child: const Text('Review changes'),
              ),
              FilledButton(
                onPressed: waiting ? null : () => decide(approve: true),
                child: Text(one ? 'Approve' : 'Approve all'),
              ),
              TextButton(
                onPressed: waiting ? null : () => decide(approve: false),
                child: const Text('Dismiss'),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _Review extends StatefulWidget {
  const _Review(this.changes);
  final List<Json> changes;

  @override
  State<_Review> createState() => _ReviewState();
}

class _ReviewState extends State<_Review> {
  late final selected = widget.changes.toSet();
  final edits = <Json, String>{};

  void finish(bool approve) {
    final changes = [
      for (final item in selected)
        <String, dynamic>{
          ...item,
          if (approve && edits.containsKey(item)) 'content': edits[item],
        },
    ];
    Navigator.pop(context, (approve: approve, changes: changes));
  }

  @override
  Widget build(BuildContext context) {
    final many = widget.changes.length > 1;
    final empty = selected.any((item) => edits[item]?.trim().isEmpty == true);
    return WorkspaceDialog(
      title: 'Review memory changes',
      actions: [
        TextButton(
          onPressed: selected.isEmpty ? null : () => finish(false),
          child: Text(many ? 'Dismiss selected' : 'Dismiss'),
        ),
        FilledButton(
          onPressed: selected.isEmpty || empty ? null : () => finish(true),
          child: Text(many ? 'Approve selected' : 'Approve'),
        ),
      ],
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 12,
        children: [
          for (final item in widget.changes) ...[
            if (many)
              CheckboxListTile(
                contentPadding: EdgeInsets.zero,
                title: Text(_label(item)),
                value: selected.contains(item),
                onChanged: (yes) => setState(() {
                  if (yes == true) {
                    selected.add(item);
                  } else {
                    selected.remove(item);
                  }
                }),
              )
            else
              Text(_label(item), style: Theme.of(context).textTheme.titleSmall),
            Text('Your message — “${item['proposed']['words']}”'),
            Text('Current memory\n${item['before']}'),
            TextFormField(
              initialValue: item['proposed']['content'],
              maxLines: null,
              enabled: selected.contains(item),
              decoration: const InputDecoration(
                labelText: 'Proposed memory',
                border: OutlineInputBorder(),
              ),
              onChanged: (text) => setState(() => edits[item] = text),
            ),
          ],
        ],
      ),
    );
  }
}
