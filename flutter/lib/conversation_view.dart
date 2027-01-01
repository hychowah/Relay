import 'package:markdown/markdown.dart' as md;
import 'package:material_ui/material_ui.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';

import 'agent_steps.dart';
import 'answer_foot.dart';
import 'chat_images.dart';
import 'chat_list.dart';
import 'memory_rewrites.dart';
import 'memory_saves.dart';
import 'pages/pages.dart';
import 'projects.dart';
import 'relay_api.dart';
import 'reply_math.dart';
import 'response_turns.dart';
import 'step_words.dart';
import 'workspace.dart';
import 'workspace_style.dart';

class ConversationMessages extends StatelessWidget {
  const ConversationMessages({
    super.key,
    required this.workspace,
    required this.controller,
    required this.onSelected,
    required this.folds,
    required this.askAgain,
    required this.say,
    this.downloads,
  });
  final Workspace workspace;
  final StepFolds folds;
  final ScrollController controller;
  final VoidCallback onSelected;

  /// Asks a question of this chat once more; null while one is on its way.
  final void Function(ChatMessage question)? askAgain;

  /// Shows a short notice above the message box.
  final ValueChanged<String> say;

  /// Desktop only. Saves an image the agent copied; without it there is no
  /// Save.
  final BrowserDownloads? downloads;
  Future<void> link(
    String href,
    List<Json> sources,
    List<ViewCommand> commands,
  ) async {
    try {
      final source = citedSource(href, sources);
      if (source != null) {
        await workspace.openSource(
          source,
          focus: sourceFocus(source, commands),
        );
      } else {
        final url = chatLink(href);
        if (url != null) {
          final opener = workspace.active?.id ?? '';
          await openLink(url, opener, workspace.openInNewTab);
        }
      }
    } catch (e) {
      workspace.error = e.toString();
      workspace.changed();
    }
  }

  AskAgain? _again(ResponseTurn turn) => switch (turn.question) {
    null => null,
    // The server takes a screenshot only with its app, and keeps that only as
    // the page that went with the message.
    ChatMessage(hasCapture: true, appId: null) => (
      send: null,
      whyNot:
          'Relay did not save which app this screenshot is from. Take a new '
          'one to ask again.',
    ),
    final question => (
      send: workspace.busy || askAgain == null
          ? null
          : () => askAgain!(question),
      whyNot: null,
    ),
  };

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final snapshot = workspace.snapshot;
    final forwards = snapshot?.forwards ?? const [];
    final checkpoint = snapshot?.checkpoint;
    final turns = snapshot == null
        ? const <ResponseTurn>[]
        : responseTurns(snapshot);
    if (turns.isEmpty &&
        forwards.isEmpty &&
        checkpoint == null &&
        !workspace.busy) {
      return _welcome(context);
    }
    // A message on its way, which has no turn of its own yet.
    final sending = workspace.busy && turns.lastOrNull?.running != true;
    final tools = snapshot?.tools ?? const <ToolRecord>[];
    final known = responseSources(tools);
    final names = StepNames(workspace.apps, tools);
    const inset = EdgeInsets.only(left: AnswerFoot.inset);
    final list = ChatList(
      controller: controller,
      // A new turn moves every other one's place in the list; each keeps what
      // it holds.
      findChildIndexCallback: (key) {
        final at = turns.indexWhere((turn) => ValueKey(turn.id) == key);
        return at < 0 ? null : turns.length - 1 - at;
      },
      padding: const EdgeInsets.fromLTRB(22 - AnswerFoot.inset, 24, 22, 12),
      itemCount: turns.length + 1,
      itemBuilder: (context, index) {
        if (index == turns.length) {
          return Padding(
            padding: inset,
            child: Column(
              children: [
                ...forwards.map(
                  (forward) => ListTile(
                    title: Text('Forwarded: ${forward['sourceTitle']}'),
                    subtitle: Text(
                      '${(forward['messageIds'] as List).length} recorded messages\n${forward['note'] ?? ''}',
                    ),
                    onTap: () async {
                      try {
                        await workspace.selectConversation(
                          forward['sourceConversationId'] as String,
                        );
                        onSelected();
                      } catch (e) {
                        workspace.error = e.toString();
                        workspace.changed();
                      }
                    },
                  ),
                ),
                if (checkpoint != null)
                  ExpansionTile(
                    title: const Text('Task checkpoint'),
                    children: [Text(checkpoint['content'] as String)],
                  ),
                if (sending && turns.isEmpty) const RelayWorking('Thinking'),
              ],
            ),
          );
        }
        final turn = turns[turns.length - 1 - index];
        final tools = turn.tools, commands = turn.commands;
        final sources = responseSources(tools);
        final citations = [
          ...sources,
          ...known.where(
            (k) => !sources.any(
              (s) =>
                  s['appId'] == k['appId'] &&
                  s['resourceId'] == k['resourceId'],
            ),
          ),
        ];
        final again = _again(turn);
        final answer = turn.answer, run = turn.run;
        // A turn that ended early offers to try again in those words.
        final cut = !['running', 'completed', null].contains(run?.status);
        final stepRuns = turn.steps.any((s) => s.status == StepStatus.running);
        return Padding(
          key: ValueKey(turn.id),
          padding: const EdgeInsets.only(bottom: 32),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: inset,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    ...turn.messages
                        .where((m) => m.role == 'user')
                        .map((m) => _question(context, m)),
                    if (turn.steps.isNotEmpty)
                      Padding(
                        padding: const EdgeInsets.only(bottom: 8),
                        child: AgentSteps(
                          turn,
                          names,
                          folds,
                          appIcon: workspace.appIcons.of,
                        ),
                      ),
                    for (final tool in tools)
                      if ((workspace.conversationId, tool.id, tool.file) case (
                        final conversation?,
                        final id?,
                        final file?,
                      ))
                        ChatImage(
                          workspace.api.toolFileUrl(conversation, id),
                          file['name'] as String,
                          onSave: switch (downloads) {
                            final downloads? => () => downloads.save(
                              file['name'] as String,
                              () => workspace.api.toolFile(conversation, id),
                            ),
                            null => null,
                          },
                        ),
                    ...turn.messages
                        .where((m) => m.role != 'user')
                        .map((m) => _reply(context, m, citations, commands)),
                    if (turn.running && !stepRuns)
                      Padding(
                        padding: const EdgeInsets.only(bottom: 14),
                        child: RelayWorking(betweenSteps(turn)),
                      ),
                    PageSuggestions(workspace, tools, onSelected),
                    if (sources.isNotEmpty) ...[
                      Wrap(
                        spacing: 6,
                        runSpacing: 6,
                        children: sources
                            .map(
                              (source) => Tooltip(
                                message: 'Open saved evidence',
                                child: ConstrainedBox(
                                  constraints: const BoxConstraints(
                                    maxWidth: 260,
                                  ),
                                  child: OutlinedButton.icon(
                                    style: OutlinedButton.styleFrom(
                                      foregroundColor: colors.onSurfaceVariant,
                                      side: BorderSide(color: colors.outline),
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: 10,
                                        vertical: 10,
                                      ),
                                      shape: RoundedRectangleBorder(
                                        borderRadius: BorderRadius.circular(7),
                                      ),
                                    ),
                                    icon: const Icon(
                                      Icons.description_outlined,
                                      size: 14,
                                    ),
                                    label: Text(
                                      source['title'] as String,
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: const TextStyle(fontSize: 11),
                                    ),
                                    onPressed: () => link(
                                      source['sourceUrl'] as String,
                                      citations,
                                      commands,
                                    ),
                                  ),
                                ),
                              ),
                            )
                            .toList(),
                      ),
                      const SizedBox(height: 14),
                    ],
                    for (final ended in turn.runs)
                      if (ended != run || cut)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 8),
                          child: TurnEnding(ended, ended == run ? again : null),
                        ),
                    MemorySaves(
                      tools: tools,
                      memoryIds: snapshot!.memoryIds,
                      versions: snapshot.memoryVersions,
                      undone: snapshot.undoneVersions,
                      onUndo: workspace.undoMemory,
                      onForget: (id) => workspace.undoMemory(id, forGood: true),
                    ),
                    if (snapshot.memoryRewrites.isNotEmpty)
                      for (final run in turn.runs)
                        MemoryRewrites(
                          key: ValueKey(run.id),
                          api: workspace.api,
                          refresh: workspace.refresh,
                          changes: snapshot.memoryRewrites
                              .where((item) => item['runId'] == run.id)
                              .toList(),
                        ),
                  ],
                ),
              ),
              if (answer != null || run?.placed == true)
                AnswerFoot(
                  // A newer reply message makes its own marks and note.
                  key: ValueKey('foot ${answer?.id}'),
                  workspace: workspace,
                  turn: turn,
                  wrong: snapshot.wrongAnswers[answer?.id],
                  again: cut || turn.running ? null : again,
                  say: say,
                ),
              if (sending && index == 0)
                const Padding(
                  padding: EdgeInsets.only(left: AnswerFoot.inset, top: 14),
                  child: RelayWorking('Thinking'),
                ),
            ],
          ),
        );
      },
    );
    // One selection for the whole chat, rather than a SelectableText per
    // block: in this reversed list SelectableText moves a drag's start the
    // wrong way as the list scrolls, and one selection can run across messages
    // and tool calls.
    return _LatestAnswer(controller, child: SelectionArea(child: list));
  }

  Widget _welcome(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return LayoutBuilder(
      builder: (context, size) => SingleChildScrollView(
        padding: const EdgeInsets.all(28),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            SizedBox(height: size.maxHeight > 360 ? 50 : 8),
            const RelayMark(size: 36),
            const SizedBox(height: 22),
            const Text(
              'Let’s work on it.',
              style: TextStyle(
                fontSize: 24,
                fontWeight: FontWeight.w600,
                letterSpacing: -.6,
              ),
            ),
            const SizedBox(height: 10),
            Text(
              'Ask about what you’re viewing, compare information across apps, or pick up an earlier conversation.',
              style: TextStyle(
                fontSize: 14,
                height: 1.7,
                color: colors.onSurfaceVariant,
              ),
            ),
            const SizedBox(height: 26),
            Container(
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(
                color: colors.surfaceContainerHighest,
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: colors.outline),
              ),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Icon(Icons.layers_outlined, size: 18, color: colors.primary),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      'Open an app to give Relay context. Your conversation stays with you as you switch tabs.',
                      style: TextStyle(
                        fontSize: 12,
                        height: 1.6,
                        color: colors.onSurfaceVariant,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  /// The user's question, with the picture and the page that went with it.
  Widget _question(BuildContext context, ChatMessage m) {
    final colors = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.only(bottom: 14),
      child: FractionallySizedBox(
        widthFactor: .85,
        alignment: Alignment.centerRight,
        child: Semantics(
          container: true,
          label: 'You',
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.end,
            spacing: 6,
            children: [
              if (m.hasCapture)
                ChatImage(
                  switch ((workspace.conversationId, m.id)) {
                    (final conversation?, final message?) =>
                      workspace.api.captureUrl(conversation, message),
                    _ => null,
                  },
                  // Shown also for messages sent before screenshots were saved.
                  'Screenshot attached',
                  fromUser: true,
                ),
              Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: 14,
                  vertical: 10,
                ),
                decoration: BoxDecoration(
                  color: colors.primaryContainer,
                  borderRadius: BorderRadius.circular(12),
                ),
                child: Text(
                  m.text,
                  style: TextStyle(
                    fontSize: 14,
                    height: 22 / 14,
                    color: colors.onSurface,
                  ),
                ),
              ),
              Text(
                switch (_page(m)) {
                  final page? => 'Asked from $page',
                  null => 'No page included',
                },
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  fontSize: 12,
                  height: 18 / 12,
                  color: colors.onSurfaceVariant,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  /// The page that went with [m]: its title, or its app's name.
  String? _page(ChatMessage m) {
    if (m.context case {'source': {'title': final String title}}) return title;
    final id = m.appId;
    if (m.appContext
        case {
          'appId': 'browser',
          'surface': {'state': {'title': final String title}},
        }
        when title.trim().isNotEmpty) {
      return title.trim();
    }
    return workspace.apps.where((app) => app.id == id).firstOrNull?.name ?? id;
  }

  Widget _reply(
    BuildContext context,
    ChatMessage m,
    List<Json> citations,
    List<ViewCommand> commands,
  ) {
    final colors = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.only(bottom: 14),
      child: Semantics(
        container: true,
        explicitChildNodes: true,
        label: 'Relay',
        child: MarkdownBody(
          data: m.text,
          styleSheet: MarkdownStyleSheet(
            p: TextStyle(
              fontFamily: '.AppleSystemUIFont',
              fontSize: 14,
              height: 1.65,
              color: colors.onSurface,
            ),
            h1: TextStyle(
              fontFamily: '.AppleSystemUIFont',
              fontSize: 22,
              height: 1.35,
              fontWeight: FontWeight.w600,
              color: colors.onSurface,
            ),
            h2: TextStyle(
              fontFamily: '.AppleSystemUIFont',
              fontSize: 18,
              height: 1.4,
              fontWeight: FontWeight.w600,
              color: colors.onSurface,
            ),
            h3: TextStyle(
              fontFamily: '.AppleSystemUIFont',
              fontSize: 15,
              height: 1.4,
              fontWeight: FontWeight.w600,
              color: colors.onSurface,
            ),
            h1Padding: const EdgeInsets.only(top: 8, bottom: 8),
            h2Padding: const EdgeInsets.only(top: 8, bottom: 6),
            h3Padding: const EdgeInsets.only(top: 6, bottom: 4),
            // The package fills unset styles from Flutter's default light
            // theme, not this app's, so text it shows needs a colour here.
            h4: TextStyle(color: colors.onSurface),
            h5: TextStyle(color: colors.onSurface),
            h6: TextStyle(color: colors.onSurface),
            blockquote: TextStyle(color: colors.onSurface),
            checkbox: TextStyle(color: colors.primary),
            horizontalRuleDecoration: BoxDecoration(
              border: Border(top: BorderSide(width: 5, color: colors.outline)),
            ),
            blockSpacing: 12,
            listIndent: 20,
            listBullet: TextStyle(
              fontFamily: '.AppleSystemUIFont',
              fontSize: 14,
              color: colors.onSurfaceVariant,
            ),
            tableHeadAlign: TextAlign.start,
            tableHead: TextStyle(
              fontFamily: '.AppleSystemUIFont',
              fontSize: 13,
              color: colors.onSurfaceVariant,
            ),
            tableBody: TextStyle(
              fontFamily: '.AppleSystemUIFont',
              fontSize: 13,
              color: colors.onSurface,
            ),
            tableBorder: TableBorder(
              horizontalInside: BorderSide(color: colors.outline),
              bottom: BorderSide(color: colors.outline),
            ),
            tableCellsPadding: const EdgeInsets.fromLTRB(0, 7, 16, 7),
            a: TextStyle(
              fontFamily: '.AppleSystemUIFont',
              color: colors.primary,
              decoration: TextDecoration.underline,
            ),
            code: TextStyle(
              fontFamily: 'monospace',
              fontSize: 12,
              color: colors.onSurface,
              backgroundColor: colors.surfaceContainerHighest,
            ),
            codeblockDecoration: BoxDecoration(
              color: colors.surfaceContainerHighest,
              borderRadius: BorderRadius.circular(8),
            ),
            blockquoteDecoration: BoxDecoration(
              border: Border(left: BorderSide(color: colors.primary, width: 2)),
            ),
            blockquotePadding: const EdgeInsets.symmetric(
              horizontal: 14,
              vertical: 8,
            ),
          ),
          blockSyntaxes: const [MathLinesSyntax()],
          inlineSyntaxes: [MathSyntax()],
          builders: {
            'math': MathBuilder(),
            'code': SourceCodeBuilder(
              citations,
              (source) =>
                  link(source['sourceUrl'] as String, [source], commands),
            ),
          },
          imageBuilder: (uri, title, alt) => Text(alt ?? ''),
          onTapLink: (_, href, _) {
            if (href != null) link(href, citations, commands);
          },
        ),
      ),
    );
  }
}

class SavedReport extends StatelessWidget {
  const SavedReport({
    super.key,
    required this.report,
    this.error,
    this.actions,
  });
  final Json report;
  final String? error;

  /// What the user can do about [error], shown below it.
  final Widget? actions;
  @override
  Widget build(BuildContext context) => ListView(
    padding: const EdgeInsets.all(24),
    children: [
      Text(
        report['source']['title'] as String,
        style: Theme.of(context).textTheme.headlineSmall,
      ),
      if (error != null)
        Text(
          'The saved evidence is available. Its app view could not open: $error',
        ),
      if (error != null && actions != null)
        Padding(padding: const EdgeInsets.only(top: 8), child: actions),
      ...(report['sections'] as List).cast<Json>().map(
        (s) => Padding(
          padding: const EdgeInsets.symmetric(vertical: 12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                s['title'] as String,
                style: Theme.of(context).textTheme.titleMedium,
              ),
              SelectableText(s['text'] as String),
            ],
          ),
        ),
      ),
    ],
  );
}

class SourceCodeBuilder extends MarkdownElementBuilder {
  SourceCodeBuilder(this.sources, this.open);
  final List<Json> sources;
  final Future<void> Function(Json) open;
  @override
  Widget? visitElementAfterWithContext(
    BuildContext context,
    md.Element element,
    TextStyle? preferredStyle,
    TextStyle? parentStyle,
  ) {
    if (element.textContent.contains('\n')) return null;
    final source = citedSource(element.textContent, sources);
    if (source == null) return null;
    return InkWell(
      onTap: () => open(source),
      child: Text(
        element.textContent,
        style: preferredStyle?.copyWith(
          color: Theme.of(context).colorScheme.primary,
        ),
      ),
    );
  }
}

/// The chat's [child] list, with a button back to its end once the user is far
/// from it, by scrolling or because something large opened.
class _LatestAnswer extends StatefulWidget {
  const _LatestAnswer(this.messages, {required this.child});
  final ScrollController messages;
  final Widget child;
  @override
  State<_LatestAnswer> createState() => _LatestAnswerState();
}

class _LatestAnswerState extends State<_LatestAnswer> {
  ScrollController get messages => widget.messages;

  @override
  Widget build(BuildContext context) => Stack(
    fit: StackFit.expand,
    children: [
      // The controller tells of scrolling only, not of a list that grew.
      NotificationListener<ScrollMetricsNotification>(
        onNotification: (_) {
          setState(() {});
          return false;
        },
        child: widget.child,
      ),
      Positioned(
        bottom: 4,
        left: 0,
        right: 0,
        child: Center(
          child: AnimatedBuilder(
            animation: messages,
            builder: (context, _) =>
                messages.positions.length == 1 && messages.offset > 200
                ? _button(Theme.of(context))
                : const SizedBox.shrink(),
          ),
        ),
      ),
    ],
  );

  Widget _button(ThemeData theme) => OutlinedButton(
    onPressed: () => messages.animateTo(
      0,
      duration: const Duration(milliseconds: 200),
      curve: Curves.easeOut,
    ),
    style: OutlinedButton.styleFrom(
      backgroundColor: theme.colorScheme.surface,
      foregroundColor: theme.colorScheme.onSurface,
      side: BorderSide(color: theme.colorScheme.outlineVariant),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
      elevation: 2,
      visualDensity: VisualDensity.standard,
      minimumSize: Size(132, pressHeight(theme, 36)),
    ),
    child: const Text(
      'Latest answer',
      style: TextStyle(fontSize: 13, fontWeight: FontWeight.w500),
    ),
  );
}
