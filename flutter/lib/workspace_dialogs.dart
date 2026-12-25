import 'package:material_ui/material_ui.dart';

import 'memory_saves.dart';
import 'relay_api.dart';
import 'workspace.dart';
import 'workspace_style.dart';

class WorkspaceDialog extends StatelessWidget {
  const WorkspaceDialog({
    super.key,
    required this.title,
    required this.child,
    this.actions = const [],
  });
  final String title;
  final Widget child;
  final List<Widget> actions;
  @override
  Widget build(BuildContext context) => AlertDialog(
    title: Text(title),
    content: SizedBox(width: 520, child: SingleChildScrollView(child: child)),
    actions: [
      TextButton(
        onPressed: () => Navigator.pop(context),
        child: const Text('Close'),
      ),
      ...actions,
    ],
  );
}

Future<void> showBots(
  BuildContext context,
  Workspace w,
  VoidCallback selected,
) async {
  await w.loadBots();
  await w.refreshApps();
  if (!context.mounted) return;
  String? error;
  await showDialog<void>(
    context: context,
    builder: (context) => StatefulBuilder(
      builder: (context, update) => WorkspaceDialog(
        title: 'Bots',
        actions: [
          FilledButton(
            onPressed: () async {
              await showDialog<void>(
                context: context,
                builder: (_) => BotEditor(workspace: w),
              );
              if (context.mounted) update(() {});
            },
            child: const Text('Create bot'),
          ),
        ],
        child: Column(
          mainAxisSize: MainAxisSize.min,
          spacing: 16,
          children: [
            if (error != null) Text(error!),
            ListTile(
              title: const Text('Personal chat'),
              selected: w.selectedBotId == null,
              onTap: () async {
                try {
                  await w.newConversation(botId: null, changeBot: true);
                  if (context.mounted) {
                    selected();
                    Navigator.pop(context);
                  }
                } catch (e) {
                  if (context.mounted) update(() => error = e.toString());
                }
              },
            ),
            ...w.bots.map(
              (bot) => ListTile(
                title: Text(bot['name'] as String),
                subtitle: Text(bot['objective'] as String, maxLines: 2),
                selected: bot['id'] == w.selectedBotId,
                trailing: IconButton(
                  tooltip: 'Edit bot',
                  icon: const Icon(Icons.edit_outlined),
                  onPressed: () async {
                    await showDialog<void>(
                      context: context,
                      builder: (_) => BotEditor(workspace: w, bot: bot),
                    );
                    if (context.mounted) update(() {});
                  },
                ),
                onTap: () async {
                  try {
                    await w.newConversation(
                      botId: bot['id'] as String,
                      changeBot: true,
                    );
                    if (context.mounted) {
                      selected();
                      Navigator.pop(context);
                    }
                  } catch (e) {
                    if (context.mounted) update(() => error = e.toString());
                  }
                },
              ),
            ),
          ],
        ),
      ),
    ),
  );
}

class BotEditor extends StatefulWidget {
  const BotEditor({super.key, required this.workspace, this.bot});
  final Workspace workspace;
  final Json? bot;
  @override
  State<BotEditor> createState() => _BotEditorState();
}

class _BotEditorState extends State<BotEditor> {
  late final name = TextEditingController(
    text: widget.bot?['name'] as String? ?? '',
  );
  late final objective = TextEditingController(
    text: widget.bot?['objective'] as String? ?? '',
  );
  late final scope = TextEditingController(
    text: widget.bot?['scope'] as String? ?? '',
  );
  late final appIds = Set<String>.from(
    widget.bot?['appIds'] as List? ??
        widget.workspace.apps.map((a) => a.id).toList(),
  );
  String? error;
  bool saving = false;
  @override
  void dispose() {
    name.dispose();
    objective.dispose();
    scope.dispose();
    super.dispose();
  }

  Future<void> save() async {
    setState(() {
      saving = true;
      error = null;
    });
    try {
      await widget.workspace.api.saveBot(widget.bot?['id'] as String?, {
        'name': name.text,
        'objective': objective.text,
        'scope': scope.text,
        // Save what the checkboxes show: an app no longer registered is dropped.
        'appIds': [
          for (final app in widget.workspace.apps)
            if (appIds.contains(app.id)) app.id,
        ],
      });
      await widget.workspace.loadBots();
      if (mounted) Navigator.pop(context);
    } catch (e) {
      if (mounted) setState(() => error = e.toString());
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  @override
  Widget build(BuildContext context) => WorkspaceDialog(
    title: widget.bot == null ? 'Create bot' : 'Edit bot',
    actions: [
      FilledButton(
        onPressed: saving ? null : save,
        child: const Text('Save bot'),
      ),
    ],
    child: Column(
      mainAxisSize: MainAxisSize.min,
      spacing: 16,
      children: [
        TextField(
          controller: name,
          decoration: const InputDecoration(labelText: 'Name'),
        ),
        TextField(
          controller: objective,
          maxLines: 3,
          decoration: const InputDecoration(labelText: 'Objective'),
        ),
        TextField(
          controller: scope,
          maxLines: 3,
          decoration: const InputDecoration(labelText: 'Scope'),
        ),
        const SizedBox(height: 12),
        const Align(
          alignment: Alignment.centerLeft,
          child: Text('Allowed apps'),
        ),
        ...widget.workspace.apps.map(
          (app) => CheckboxListTile(
            title: Text(app.name),
            value: appIds.contains(app.id),
            onChanged: saving
                ? null
                : (value) => setState(() {
                    value == true ? appIds.add(app.id) : appIds.remove(app.id);
                  }),
          ),
        ),
        if (error != null) Text(error!),
      ],
    ),
  );
}

class MemoryDialog extends StatefulWidget {
  const MemoryDialog({
    super.key,
    required this.workspace,
    required this.onSelected,
  });
  final Workspace workspace;
  final VoidCallback onSelected;
  @override
  State<MemoryDialog> createState() => _MemoryDialogState();
}

class _MemoryDialogState extends State<MemoryDialog> {
  List<Json> entries = [];
  String? botId, error;
  bool loading = true;
  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load() async {
    setState(() {
      loading = true;
      error = null;
    });
    final scope = botId;
    try {
      final result = await widget.workspace.api.memories(scope);
      if (mounted && botId == scope) setState(() => entries = result);
    } catch (e) {
      if (mounted) setState(() => error = e.toString());
    } finally {
      if (mounted && botId == scope) setState(() => loading = false);
    }
  }

  Future<void> edit([Json? entry]) async {
    await showDialog<void>(
      context: context,
      builder: (_) =>
          MemoryEditor(api: widget.workspace.api, botId: botId, entry: entry),
    );
    if (mounted) await load();
  }

  Future<void> forget(Json entry) async {
    try {
      await widget.workspace.api.forgetMemory(entry['id'] as String);
      await load();
    } catch (e) {
      if (mounted) setState(() => error = e.toString());
    }
  }

  @override
  Widget build(BuildContext context) => WorkspaceDialog(
    title: 'Memory',
    actions: [
      FilledButton(
        onPressed: loading ? null : () => edit(),
        child: const Text('Add memory'),
      ),
    ],
    child: Column(
      mainAxisSize: MainAxisSize.min,
      spacing: 16,
      children: [
        DropdownButtonFormField<String>(
          initialValue: botId ?? '',
          decoration: const InputDecoration(labelText: 'Scope'),
          items: [
            const DropdownMenuItem(
              value: '',
              child: Text('Shared preferences'),
            ),
            ...widget.workspace.bots.map(
              (bot) => DropdownMenuItem(
                value: bot['id'] as String,
                child: Text(bot['name'] as String),
              ),
            ),
          ],
          onChanged: (value) {
            botId = value == '' ? null : value;
            load();
          },
        ),
        if (loading) const LinearProgressIndicator(),
        if (error != null) Text(error!),
        if (entries.isEmpty && !loading)
          const Padding(
            padding: EdgeInsets.all(20),
            child: Text('No memories yet'),
          )
        else if (!loading)
          Text(
            'Forget removes a memory and its earlier values. The messages in a conversation stay until you delete that conversation.',
            style: Theme.of(context).textTheme.bodySmall,
          ),
        ...entries.map(
          (entry) => Column(
            children: [
              ListTile(
                title: Text(entry['key'] as String),
                subtitle: _MemoryValues(entry),
                onTap: () => edit(entry),
                trailing: ConfirmDeleteButton(
                  tooltip: 'Forget memory',
                  label: 'Forget',
                  onConfirmed: () => forget(entry),
                ),
              ),
              if (entry['sourceConversationId'] != null)
                TextButton(
                  onPressed: () async {
                    try {
                      await widget.workspace.selectConversation(
                        entry['sourceConversationId'] as String,
                      );
                      if (context.mounted) {
                        widget.onSelected();
                        Navigator.pop(context);
                      }
                    } catch (e) {
                      if (mounted) setState(() => error = e.toString());
                    }
                  },
                  child: const Text('Open source conversation'),
                ),
            ],
          ),
        ),
      ],
    ),
  );
}

class ForwardDialog extends StatefulWidget {
  const ForwardDialog({
    super.key,
    required this.workspace,
    required this.onSelected,
  });
  final Workspace workspace;
  final VoidCallback onSelected;
  @override
  State<ForwardDialog> createState() => _ForwardDialogState();
}

class _ForwardDialogState extends State<ForwardDialog> {
  final note = TextEditingController();
  String? botId, error;
  bool saving = false;
  @override
  void dispose() {
    note.dispose();
    super.dispose();
  }

  Future<void> forward() async {
    setState(() => saving = true);
    try {
      final next = await widget.workspace.api.forwardConversation(
        widget.workspace.conversationId!,
        {'botId': botId, 'note': note.text},
      );
      await widget.workspace.selectConversation(next);
      if (mounted) {
        widget.onSelected();
        Navigator.pop(context);
      }
    } catch (e) {
      if (mounted) setState(() => error = e.toString());
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  @override
  Widget build(BuildContext context) => WorkspaceDialog(
    title: 'Forward conversation',
    actions: [
      FilledButton(
        onPressed: saving || botId == null || widget.workspace.busy
            ? null
            : forward,
        child: const Text('Forward'),
      ),
    ],
    child: Column(
      mainAxisSize: MainAxisSize.min,
      spacing: 16,
      children: [
        DropdownButtonFormField<String>(
          decoration: const InputDecoration(labelText: 'Bot'),
          items: widget.workspace.bots
              .map(
                (bot) => DropdownMenuItem(
                  value: bot['id'] as String,
                  child: Text(bot['name'] as String),
                ),
              )
              .toList(),
          onChanged: saving ? null : (value) => setState(() => botId = value),
        ),
        TextField(
          controller: note,
          maxLines: 4,
          decoration: const InputDecoration(
            labelText: 'Handoff note (optional)',
          ),
        ),
        if (error != null) Text(error!),
      ],
    ),
  );
}

/// What a memory says and when that holds, what the user said for it, and the
/// values planned and replaced.
class _MemoryValues extends StatelessWidget {
  const _MemoryValues(this.memory);
  final Json memory;

  @override
  Widget build(BuildContext context) {
    final small = Theme.of(context).textTheme.bodySmall;
    String day(Json value) => MaterialLocalizations.of(context)
        .formatShortDate(DateTime.parse(value['statedAt'] as String).toLocal());
    String source(Json value) => switch (value) {
      {'origin': 'hand edit'} => 'You wrote this on ${day(value)}.',
      {'origin': 'inferred', 'words': final String words} =>
        'Relay’s reading of what you said on ${day(value)}: “$words”',
      {'words': final String words} => 'You said on ${day(value)}: “$words”',
      _ => 'Saved from what you said on ${day(value)}.',
    };
    final earlier = ((memory['earlier'] as List?) ?? []).cast<Json>();
    final condition = memoryCondition(memory);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 4,
      children: [
        Text(memory['content'] as String),
        if (condition != null) Text('Applies $condition.', style: small),
        if (memory['open'] == true) Text('Not decided yet.', style: small),
        Text(source(memory), style: small),
        for (final value in ((memory['planned'] as List?) ?? []).cast<Json>())
          Text(
            'Planned from ${value['appliesFrom']}: ${value['content']}\n${source(value)}',
            style: small,
          ),
        for (final value in earlier)
          Text('Earlier: ${value['content']}\n${source(value)}', style: small),
      ],
    );
  }
}

class MemoryEditor extends StatefulWidget {
  const MemoryEditor({super.key, required this.api, this.botId, this.entry});
  final RelayApi api;
  final String? botId;
  final Json? entry;
  @override
  State<MemoryEditor> createState() => _MemoryEditorState();
}

class _MemoryEditorState extends State<MemoryEditor> {
  late final name = TextEditingController(
    text: widget.entry?['key'] as String? ?? '',
  );
  late final content = TextEditingController(
    text: widget.entry?['content'] as String? ?? '',
  );
  String? error;
  bool saving = false;
  @override
  void dispose() {
    name.dispose();
    content.dispose();
    super.dispose();
  }

  Future<void> save() async {
    setState(() {
      saving = true;
      error = null;
    });
    try {
      await widget.api.saveMemory(widget.entry?['id'] as String?, {
        'botId': widget.botId,
        'key': name.text,
        'content': content.text,
      });
      if (mounted) Navigator.pop(context);
    } catch (e) {
      if (mounted) {
        setState(() {
          error = e.toString();
          saving = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) => WorkspaceDialog(
    title: widget.entry == null ? 'Add memory' : 'Edit memory',
    actions: [
      FilledButton(
        onPressed: saving ? null : save,
        child: const Text('Save memory'),
      ),
    ],
    child: Column(
      mainAxisSize: MainAxisSize.min,
      spacing: 16,
      children: [
        TextField(
          controller: name,
          enabled: widget.entry == null,
          decoration: const InputDecoration(labelText: 'Name'),
        ),
        TextField(
          controller: content,
          minLines: 3,
          maxLines: 8,
          decoration: const InputDecoration(labelText: 'Memory'),
        ),
        if (error != null) Text(error!),
      ],
    ),
  );
}
