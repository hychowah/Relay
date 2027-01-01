// Projects: the one each message is about, the user's page on it, and the
// decisions kept in it. Relay puts each message in a project unless the user
// chose one for the chat. Only the user changes the page; the agent suggests.
import 'dart:async';

import 'package:material_ui/material_ui.dart';

import 'page_suggestions.dart';
import 'relay_api.dart';
import 'workspace.dart';
import 'workspace_dialogs.dart';
import 'workspace_style.dart';

const projectIcon = Icons.inventory_2_outlined;
const relayChoosesIcon = Icons.auto_awesome_outlined;

/// The most characters the server lets a page hold.
const _pageLimit = 4000;

/// A menu of the user's projects, asked for each time it opens.
mixin _ProjectMenu<T extends StatefulWidget> on State<T> {
  List<Project> projects = [];
  Workspace get w;

  /// Runs [act], and shows why it failed where the chat shows its errors.
  Future<void> attempt(Future<void> Function() act) async {
    try {
      await act();
    } catch (e) {
      w.error = e.toString();
      w.changed();
    }
  }

  Future<void> _load() async {
    final result = await w.api.projects();
    if (mounted) setState(() => projects = result);
  }

  void toggle(MenuController menu) {
    if (menu.isOpen) return menu.close();
    menu.open();
    unawaited(attempt(_load));
  }
}

/// The project of the shown chat, in its header, with a menu to choose one for
/// all of it. In colour when the user chose it; in grey, with Relay's mark,
/// when Relay chooses for each message, and then it is the last message's.
class ProjectButton extends StatefulWidget {
  const ProjectButton(this.workspace, this.onSelected, {super.key});
  final Workspace workspace;
  final VoidCallback onSelected;
  @override
  State<ProjectButton> createState() => _ProjectButtonState();
}

class _ProjectButtonState extends State<ProjectButton> with _ProjectMenu {
  @override
  Workspace get w => widget.workspace;

  Future<void> create() async {
    final conversation = w.conversationId;
    final project = await _editProject(context, w);
    if (project != null) {
      await w.changeProject(conversation, (id: project.id, name: project.name));
    }
  }

  Widget choice(ProjectName? project) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    return MenuItemButton(
      leadingIcon: Icon(
        project == null ? relayChoosesIcon : projectIcon,
        size: 16,
      ),
      trailingIcon: w.project?.id == project?.id
          ? const Icon(Icons.check, size: 16, semanticLabel: 'Chosen')
          : null,
      onPressed: w.busy
          ? null
          : () => attempt(() => w.changeProject(w.conversationId, project)),
      child: project != null
          ? Text(project.name)
          : Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text('Relay chooses'),
                Text(
                  'For each message, from what you ask',
                  style: TextStyle(fontSize: 12, color: muted),
                ),
              ],
            ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), colors = theme.colorScheme;
    final chosen = w.project;
    final project = chosen ?? w.snapshot?.runs.lastOrNull?.project;
    final color = chosen == null ? colors.onSurfaceVariant : colors.primary;
    return MenuAnchor(
      animated: !MediaQuery.disableAnimationsOf(context),
      builder: (context, controller, child) => Tooltip(
        message: chosen != null
            ? 'You chose this project for the chat'
            : project != null
            ? 'Relay chose this project for the last message'
            : 'Relay chooses a project for each message',
        child: TextButton(
          style: TextButton.styleFrom(
            foregroundColor: color,
            minimumSize: Size(0, pressHeight(theme, 24)),
            padding: const EdgeInsets.symmetric(horizontal: 4),
            visualDensity: VisualDensity.standard,
            tapTargetSize: MaterialTapTargetSize.shrinkWrap,
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(6),
            ),
          ),
          onPressed: () => toggle(controller),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            spacing: 4,
            children: [
              Icon(chosen == null ? relayChoosesIcon : projectIcon, size: 13),
              Flexible(
                child: Text(
                  project?.name ?? 'Relay chooses',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w400,
                  ),
                ),
              ),
              const Icon(Icons.expand_more, size: 14),
            ],
          ),
        ),
      ),
      menuChildren: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 6, 12, 6),
          child: Text(
            'Project for this chat',
            style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant),
          ),
        ),
        choice(null),
        for (final item in projects) choice((id: item.id, name: item.name)),
        const Divider(height: 9),
        if (project != null)
          MenuItemButton(
            leadingIcon: const Icon(projectIcon, size: 16),
            onPressed: () =>
                showProject(context, w, project.id, widget.onSelected),
            child: Text('Open ${project.name}'),
          ),
        MenuItemButton(
          leadingIcon: const Icon(Icons.add, size: 16),
          onPressed: w.busy ? null : () => attempt(create),
          child: const Text('New project'),
        ),
        if (chosen != null && w.conversationId != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 10),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 240),
              child: Text(
                'In another project, this chat keeps its messages and what the agent found for it. What it saved stays in ${chosen.name}.',
                style: Theme.of(context).textTheme.bodySmall,
              ),
            ),
          ),
      ],
    );
  }
}

/// The project a reply is about and, where Relay chose it, a menu to put it
/// right. [say] tells the user that it moved.
class ReplyProject extends StatefulWidget {
  const ReplyProject(this.workspace, this.run, this.say, {super.key});
  final Workspace workspace;
  final ConversationRun run;
  final ValueChanged<String> say;
  @override
  State<ReplyProject> createState() => _ReplyProjectState();
}

class _ReplyProjectState extends State<ReplyProject> with _ProjectMenu {
  bool moving = false;
  @override
  Workspace get w => widget.workspace;

  Future<void> correct(Project? project) async {
    // The chat can close before the answer comes.
    final say = widget.say;
    setState(() => moving = true);
    await attempt(() async {
      await w.api.correctProject(widget.run.id, project?.id);
      say('This reply is in ${project?.name ?? 'no project'} now.');
    });
    await w.refresh();
    if (mounted) setState(() => moving = false);
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final muted = colors.onSurfaceVariant;
    final project = widget.run.project;
    Widget named({bool menu = false}) => Row(
      mainAxisSize: MainAxisSize.min,
      spacing: 6,
      children: [
        Icon(projectIcon, size: 16, color: muted),
        Flexible(
          child: Text(
            project?.name ?? 'No project',
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(fontSize: 12, letterSpacing: 0, color: muted),
          ),
        ),
        if (menu) Icon(Icons.expand_more, size: 14, color: muted),
      ],
    );
    if (w.project != null || widget.run.status == 'running') {
      return Padding(
        padding: const EdgeInsets.symmetric(horizontal: 8),
        child: named(),
      );
    }
    Widget choice(Project? item, String name) => MenuItemButton(
      trailingIcon: item?.id == project?.id
          ? Icon(Icons.check, size: 16, color: colors.primary)
          : null,
      onPressed: () {
        if (item?.id != project?.id) unawaited(correct(item));
      },
      child: Text(name),
    );
    return MenuAnchor(
      animated: !MediaQuery.disableAnimationsOf(context),
      builder: (context, controller, _) => Tooltip(
        message: 'What this reply is about',
        child: TextButton(
          onPressed: moving ? null : () => toggle(controller),
          style: TextButton.styleFrom(
            minimumSize: Size(0, pressHeight(theme, 32)),
            padding: const EdgeInsets.symmetric(horizontal: 8),
            visualDensity: VisualDensity.standard,
            tapTargetSize: MaterialTapTargetSize.shrinkWrap,
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(8),
            ),
          ),
          child: named(menu: true),
        ),
      ),
      menuChildren: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 6, 12, 6),
          child: Text(
            'This reply is about',
            style: TextStyle(fontSize: 12, color: muted),
          ),
        ),
        for (final item in projects) choice(item, item.name),
        choice(null, 'No project'),
      ],
    );
  }
}

/// Every project, to open, rename or create.
Future<void> showProjects(
  BuildContext context,
  Workspace w,
  VoidCallback onSelected,
) async {
  final id = await showWorkspaceDialog<String>(
    context: context,
    builder: (_) => _ProjectsDialog(w),
  );
  if (id != null && context.mounted) {
    await showProject(context, w, id, onSelected);
  }
}

/// Project [id]'s page and memories. [onSelected] hears that a memory's source
/// conversation was opened.
Future<void> showProject(
  BuildContext context,
  Workspace w,
  String id,
  VoidCallback onSelected,
) async {
  await showWorkspaceDialog<void>(
    context: context,
    builder: (_) => _ProjectDialog(w, id, onSelected),
  );
  // What was decided here shows in the chat's line at once.
  await w.refresh();
}

/// Asks for a new project's name, or another for [project]: the project saved,
/// or null when the user left.
Future<Project?> _editProject(
  BuildContext context,
  Workspace w, [
  Project? project,
]) => showWorkspaceDialog<Project>(
  context: context,
  builder: (_) => _ProjectEditor(w, project),
);

class _ProjectsDialog extends StatefulWidget {
  const _ProjectsDialog(this.workspace);
  final Workspace workspace;
  @override
  State<_ProjectsDialog> createState() => _ProjectsDialogState();
}

class _ProjectsDialogState extends State<_ProjectsDialog> {
  List<Project>? projects;
  String? error;

  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load() async {
    try {
      final result = await widget.workspace.api.projects();
      if (mounted) setState(() => projects = result);
    } catch (e) {
      if (mounted) setState(() => error = e.toString());
    }
  }

  @override
  Widget build(BuildContext context) => WorkspaceDialog(
    title: 'Projects',
    actions: [
      FilledButton(
        onPressed: () async {
          final project = await _editProject(context, widget.workspace);
          if (project != null && context.mounted) {
            Navigator.pop(context, project.id);
          }
        },
        child: const Text('New project'),
      ),
    ],
    child: Column(
      mainAxisSize: MainAxisSize.min,
      spacing: 8,
      children: [
        if (error != null)
          Text(error!)
        else if (projects == null)
          const LinearProgressIndicator()
        else if (projects!.isEmpty)
          const Text(
            'A project keeps its decisions apart. Choose one for a chat, and what you decide there stays in it. You write a page on the project, and the agent reads it.',
          ),
        for (final project in projects ?? <Project>[])
          ListTile(
            leading: Icon(
              projectIcon,
              color: Theme.of(context).colorScheme.primary,
            ),
            title: Text(project.name),
            subtitle: project.suggestion == null
                ? null
                : Text(
                    project.takesOutForgotten
                        ? 'Its page may still say what you forgot'
                        : 'The agent suggests a change to its page',
                  ),
            selected: project.id == widget.workspace.project?.id,
            trailing: IconButton(
              tooltip: 'Rename project',
              icon: const Icon(Icons.edit_outlined),
              onPressed: () async {
                await _editProject(context, widget.workspace, project);
                await load();
              },
            ),
            onTap: () => Navigator.pop(context, project.id),
          ),
      ],
    ),
  );
}

class _ProjectEditor extends StatefulWidget {
  const _ProjectEditor(this.workspace, this.project);
  final Workspace workspace;
  final Project? project;
  @override
  State<_ProjectEditor> createState() => _ProjectEditorState();
}

class _ProjectEditorState extends State<_ProjectEditor> {
  late final name = TextEditingController(text: widget.project?.name);
  String? error;
  bool saving = false;
  @override
  void dispose() {
    name.dispose();
    super.dispose();
  }

  Future<void> save() async {
    setState(() => saving = true);
    try {
      final project = await widget.workspace.api.saveProject(
        widget.project?.id,
        name.text,
      );
      if (mounted) Navigator.pop(context, project);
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
    title: widget.project == null ? 'New project' : 'Rename project',
    actions: [
      FilledButton(
        onPressed: saving ? null : save,
        child: Text(widget.project == null ? 'Create project' : 'Rename'),
      ),
    ],
    child: Column(
      mainAxisSize: MainAxisSize.min,
      spacing: 16,
      children: [
        TextField(
          controller: name,
          autofocus: true,
          onSubmitted: saving ? null : (_) => save(),
          decoration: const InputDecoration(labelText: 'Name'),
        ),
        if (error != null) Text(error!),
      ],
    ),
  );
}

class _ProjectDialog extends StatefulWidget {
  const _ProjectDialog(this.workspace, this.id, this.onSelected);
  final Workspace workspace;
  final String id;
  final VoidCallback onSelected;
  @override
  State<_ProjectDialog> createState() => _ProjectDialogState();
}

class _ProjectDialogState extends State<_ProjectDialog> {
  Project? project;
  String? error;
  bool working = false;
  RelayApi get api => widget.workspace.api;

  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load() async {
    try {
      final all = await api.projects();
      if (!mounted) return;
      setState(() => project = all.firstWhere((item) => item.id == widget.id));
    } catch (e) {
      if (mounted) setState(() => error = e.toString());
    }
  }

  /// Does [act] to the page or its suggestion and shows the project as it then
  /// is, also when another device got there first.
  Future<void> change(Future<void> Function() act) async {
    setState(() {
      working = true;
      error = null;
    });
    try {
      await act();
    } catch (e) {
      if (mounted) setState(() => error = e.toString());
    }
    await load();
    if (mounted) setState(() => working = false);
  }

  Future<void> edit(Project project, String text) async {
    await showWorkspaceDialog<void>(
      context: context,
      builder: (_) => _PageEditor(api, project, text),
    );
    await load();
  }

  @override
  Widget build(BuildContext context) {
    final project = this.project;
    final text = Theme.of(context).textTheme;
    return WorkspaceDialog(
      title: project?.name ?? 'Project',
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 12,
        children: [
          if (error != null) Text(error!),
          if (project == null && error == null) const LinearProgressIndicator(),
          if (project != null) ...[
            Row(
              children: [
                Expanded(child: Text('Page', style: text.titleSmall)),
                TextButton.icon(
                  onPressed: working ? null : () => edit(project, project.page),
                  icon: const Icon(Icons.edit_outlined, size: 18),
                  label: Text(project.version == 0 ? 'Write page' : 'Edit'),
                ),
              ],
            ),
            if (project.suggestion case final suggestion?)
              SuggestionCard(
                page: project.page,
                suggestion: suggestion,
                takesOutForgotten: project.takesOutForgotten,
                onAccept: working
                    ? null
                    : () => change(
                        () => api.acceptSuggestion(
                          project.id,
                          project.suggestionId!,
                        ),
                      ),
                onEdit: working ? null : () => edit(project, suggestion),
                onDismiss: working
                    ? null
                    : () => change(
                        () => api.dismissSuggestion(
                          project.id,
                          project.suggestionId!,
                        ),
                      ),
              ),
            if (project.page.isEmpty)
              Text(
                'Write the goal, the decisions that hold, the open problems and links to evidence. The agent reads this page in every chat of the project. It can suggest changes, but only you change it.',
                style: text.bodySmall,
              )
            else
              SelectableText(project.page),
            const Divider(),
            Text('Memories', style: text.titleSmall),
            MemoryList(
              workspace: widget.workspace,
              owner: (botId: null, projectId: project.id),
              // It takes a waiting suggestion with it, and may leave one.
              onForgotten: load,
              onSelected: () {
                widget.onSelected();
                Navigator.pop(context);
              },
            ),
          ],
        ],
      ),
    );
  }
}

/// Changes [project]'s page, starting from [text]: the page, or a suggestion.
class _PageEditor extends StatefulWidget {
  const _PageEditor(this.api, this.project, this.text);
  final RelayApi api;
  final Project project;
  final String text;
  @override
  State<_PageEditor> createState() => _PageEditorState();
}

class _PageEditorState extends State<_PageEditor> {
  late final text = TextEditingController(text: widget.text);
  String? error;
  bool saving = false;
  @override
  void dispose() {
    text.dispose();
    super.dispose();
  }

  Future<void> save() async {
    setState(() => saving = true);
    try {
      await widget.api.savePage(
        widget.project.id,
        widget.project.version,
        text.text,
      );
      if (mounted) Navigator.pop(context);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        saving = false;
        error = e is RelayApiException && e.status == 409
            ? 'The page has changed since you opened it, so this was not saved. Copy your text, close this, and edit the page as it is now.'
            : e.toString();
      });
    }
  }

  @override
  Widget build(BuildContext context) => WorkspaceDialog(
    title: '${widget.project.name}: page',
    actions: [
      FilledButton(
        onPressed: saving ? null : save,
        child: const Text('Save page'),
      ),
    ],
    child: Column(
      mainAxisSize: MainAxisSize.min,
      spacing: 12,
      children: [
        TextField(
          controller: text,
          autofocus: true,
          minLines: 10,
          maxLines: 18,
          maxLength: _pageLimit,
          decoration: const InputDecoration(
            hintText: 'Goal, decisions, open problems, links to evidence',
          ),
        ),
        if (error != null) Text(error!),
      ],
    ),
  );
}

/// "Suggested a change to Arm’s page" under the reply that made it, with
/// Review while the user has not decided.
class PageSuggestions extends StatelessWidget {
  const PageSuggestions(
    this.workspace,
    this.tools,
    this.onSelected, {
    super.key,
  });
  final Workspace workspace;

  /// This reply's tool records.
  final List<ToolRecord> tools;
  final VoidCallback onSelected;

  @override
  Widget build(BuildContext context) {
    final color = Theme.of(context).colorScheme.onSurfaceVariant;
    final open = workspace.snapshot?.openSuggestions ?? const {};
    return Column(
      children: [
        for (final tool in tools)
          // A refused suggestion has an error in place of its id.
          if ((tool.name, tool.output) case (
            'project_page_suggest',
            {
              'suggestionId': final String id,
              'projectId': final String projectId,
              'projectName': final String name,
            },
          ))
            Row(
              spacing: 8,
              children: [
                Icon(suggestionIcon, size: 16, color: color),
                Expanded(
                  child: Text(
                    'Suggested a change to $name’s page',
                    style: TextStyle(fontSize: 12, color: color),
                  ),
                ),
                if (open.contains(id))
                  TextButton(
                    onPressed: () =>
                        showProject(context, workspace, projectId, onSelected),
                    child: const Text('Review'),
                  ),
              ],
            ),
      ],
    );
  }
}
