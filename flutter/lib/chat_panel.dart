import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'agent_steps.dart';
import 'area_capture.dart';
import 'chat_composer.dart';
import 'chat_dock.dart';
import 'conversation_list.dart';
import 'conversation_view.dart';
import 'new_conversation.dart';
import 'pages/pages.dart';
import 'projects.dart';
import 'relay_records.dart';
import 'transcript_pane.dart';
import 'workspace.dart';
import 'workspace_menu.dart';
import 'workspace_style.dart';

/// From this width of the panel the conversations stand beside the chat.
const _wide = 860.0;

/// The chat panel: the conversations beside the chat or over it, and the
/// chat's header, transcript card, messages, notice and message box. What
/// outlives it, as it unmounts while chat is closed, is in [input] and
/// [conversations].
class ChatPanel extends StatefulWidget {
  const ChatPanel(
    this.workspace,
    this.input,
    this.layout,
    this.capture,
    this.actions,
    this.onConversationChosen,
    this.onNewConversation, {
    super.key,
    required this.folds,
    required this.conversations,
    this.downloads,
  });
  final Workspace workspace;
  final ChatInput input;
  final ChatLayout layout;
  final AreaCapture capture;
  final ShellActions actions;
  final VoidCallback onConversationChosen;
  final VoidCallback onNewConversation;
  final StepFolds folds;
  final ConversationList conversations;

  /// Desktop only. Saves images the agent copied into the chat.
  final BrowserDownloads? downloads;

  @override
  State<ChatPanel> createState() => _ChatPanelState();
}

class _ChatPanelState extends State<ChatPanel> {
  final _options = MenuController(), _model = MenuController();
  final _keys = FocusNode(debugLabel: 'Chat panel', skipTraversal: true);
  final _searching = FocusNode(debugLabel: 'Search conversations');
  ({String text, VoidCallback? undo})? _notice;
  Timer? _hush;
  Workspace get w => widget.workspace;
  ChatInput get input => widget.input;
  ChatLayout get layout => widget.layout;
  StepFolds get folds => widget.folds;
  ConversationList get list => widget.conversations;
  late bool _covered = list.isOpen;

  @override
  void initState() {
    super.initState();
    list.addListener(_cover);
  }

  /// The list came over the chat or went: on a desktop the keyboard goes along.
  void _cover() {
    if (_covered == list.isOpen) return;
    setState(() => _covered = list.isOpen);
    if (Theme.of(context).platform == TargetPlatform.android) return;
    if (!_covered) return input.write();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _searching.requestFocus();
    });
  }

  @override
  void dispose() {
    list
      ..removeListener(_cover)
      ..uncover();
    _hush?.cancel();
    _keys.dispose();
    _searching.dispose();
    super.dispose();
  }

  /// Shows [text] above the message box for six seconds, or ten with [undo].
  void _say(String text, {VoidCallback? undo}) {
    // A correction can end after the chat was closed.
    if (!mounted) return;
    _hush?.cancel();
    _hush = Timer(Duration(seconds: undo == null ? 6 : 10), _quiet);
    setState(() => _notice = (text: text, undo: undo));
  }

  void _quiet() {
    _hush?.cancel();
    setState(() => _notice = null);
  }

  Future<void> _choose(String id) async {
    // The panel can close before the answer comes.
    final chosen = widget.onConversationChosen;
    if (await list.choose(id)) chosen();
  }

  void _new() {
    if (list.isOpen) list.close();
    widget.onNewConversation();
  }

  Future<void> _trash(String id) async {
    final shown = id == w.conversationId, chosen = widget.onConversationChosen;
    if (!await list.moveToTrash(id)) return;
    if (shown) chosen();
    if (!mounted) return;
    // The pressed button is gone, and the keyboard with it.
    if (!_keys.hasFocus) _keys.requestFocus();
    _say(
      'Moved to Trash.',
      undo: () async {
        _quiet();
        if (!await list.restore(id)) return;
        // Back to where the user was, unless they moved on.
        if (mounted && shown && w.conversationId == null) await _choose(id);
      },
    );
  }

  void _askAgain(ChatMessage question) {
    if (question.hasCapture && w.provider['supportsImageInput'] != true) {
      return _say(
        '${w.provider['model'] ?? 'This model'} takes no pictures. Pick '
        'another model to ask this again.',
      );
    }
    unawaited(input.sendAgain(question));
  }

  /// Esc closes an open menu, else the conversations over the chat, else stops
  /// the reply. While the input method composes, the key is its own.
  KeyEventResult _escape(FocusNode _, KeyEvent event) {
    if (event is! KeyDownEvent ||
        event.logicalKey != LogicalKeyboardKey.escape ||
        input.draft.value.composing.isValid) {
      return KeyEventResult.ignored;
    }
    for (final menu in [_options, _model]) {
      if (menu.isOpen) {
        menu.close();
        return KeyEventResult.handled;
      }
    }
    if (list.isOpen) {
      list.close();
      return KeyEventResult.handled;
    }
    if (!w.busy) return KeyEventResult.ignored;
    unawaited(w.stop());
    return KeyEventResult.handled;
  }

  @override
  Widget build(BuildContext context) => Theme(
    data: agentPanelTheme(Theme.of(context).brightness),
    // A desktop click beside a text field takes the keyboard from it, and so
    // Esc from the panel. In this region the click leaves it there.
    child: TextFieldTapRegion(
      child: Listener(
        onPointerDown: (_) {
          if (!_keys.hasFocus) _keys.requestFocus();
        },
        child: Focus(
          focusNode: _keys,
          onKeyEvent: _escape,
          child: Builder(builder: _panel),
        ),
      ),
    ),
  );

  Widget _panel(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Material(
      color: colors.surface,
      child: LayoutBuilder(
        builder: (context, size) {
          final wide = size.maxWidth >= _wide;
          if (wide) {
            list.uncover();
            _covered = false;
          }
          return Row(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (wide) ...[
                SizedBox(width: 280, child: _rail()),
                VerticalDivider(width: 1, color: colors.outline),
              ],
              // Keyed: the message keeps its cursor and the chat its place as
              // the list comes and goes beside them.
              Expanded(
                key: const ValueKey('chat'),
                child: Stack(
                  fit: StackFit.expand,
                  children: [
                    ExcludeFocus(
                      excluding: _covered,
                      child: Offstage(
                        offstage: _covered,
                        child: _chat(context, wide),
                      ),
                    ),
                    if (_covered)
                      Column(
                        children: [
                          Expanded(child: _rail(onClose: list.close)),
                          if (_notice != null)
                            ColoredBox(
                              color: colors.surfaceContainerHighest,
                              child: Padding(
                                padding: const EdgeInsets.fromLTRB(
                                  12,
                                  0,
                                  12,
                                  12,
                                ),
                                child: _noticeLine(),
                              ),
                            ),
                        ],
                      ),
                  ],
                ),
              ),
            ],
          );
        },
      ),
    );
  }

  Widget _rail({VoidCallback? onClose}) => ConversationRail(
    list,
    searching: _searching,
    onChoose: _choose,
    onNew: _new,
    onTrash: _trash,
    onClose: onClose,
  );

  Widget _noticeLine() =>
      _Notice(_notice!.text, undo: _notice!.undo, onDismiss: _quiet);

  Widget _header(BuildContext context, bool wide) {
    final colors = Theme.of(context).colorScheme;
    return Container(
      // On a phone the project's tall button brings its own room.
      padding: Theme.of(context).platform == TargetPlatform.android
          ? const EdgeInsets.fromLTRB(18, 8, 8, 0)
          : const EdgeInsets.fromLTRB(18, 10, 12, 10),
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: colors.outline)),
      ),
      child: Row(
        spacing: 2,
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                // In line with the project's icon, inside its button.
                Padding(
                  padding: const EdgeInsets.only(left: 4),
                  child: Semantics(
                    header: true,
                    child: Text(
                      w.snapshot?.conversation?.title ?? 'New conversation',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 14,
                        height: 20 / 14,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                ),
                Row(
                  children: [
                    if (w.activeBot?['name'] case final String bot) ...[
                      const SizedBox(width: 4),
                      Flexible(
                        child: Text(
                          bot,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 12,
                            height: 18 / 12,
                            color: colors.onSurfaceVariant,
                          ),
                        ),
                      ),
                      const SizedBox(width: 6),
                    ],
                    Flexible(
                      child: ProjectButton(w, widget.onConversationChosen),
                    ),
                  ],
                ),
              ],
            ),
          ),
          IconButton(
            tooltip: 'New conversation',
            onPressed: w.sending ? null : _new,
            icon: const Icon(Icons.edit_square, size: 17),
          ),
          if (!wide)
            IconButton(
              tooltip: 'Conversation history',
              onPressed: w.sending ? null : list.open,
              icon: const Icon(Icons.history_rounded),
            ),
          _more(),
        ],
      ),
    );
  }

  Widget _more() => MenuAnchor(
    controller: _options,
    animated: !MediaQuery.disableAnimationsOf(context),
    builder: (context, controller, child) => IconButton(
      tooltip: 'Conversation options',
      onPressed: () =>
          controller.isOpen ? controller.close() : controller.open(),
      icon: const Icon(Icons.more_horiz),
    ),
    menuChildren: [
      actionItem(
        widget.actions,
        WorkspaceAction.forward,
        'Forward conversation',
        Icons.forward_to_inbox_outlined,
        enabled: w.conversationId != null && !w.busy && w.bots.isNotEmpty,
      ),
      MenuItemButton(
        leadingIcon: const Icon(Icons.unfold_more, size: 17),
        onPressed: () {
          w.recorder.action(
            layout.only ? 'show workspace' : 'expand conversation',
          );
          layout.toggleOnly();
        },
        child: Text(layout.only ? 'Show workspace' : 'Expand conversation'),
      ),
      ListenableBuilder(
        listenable: folds,
        builder: (context, _) => MenuItemButton(
          leadingIcon: const Icon(Icons.checklist, size: 17),
          onPressed: () => folds.hideAll(!folds.allHidden),
          child: Text(folds.allHidden ? 'Show all steps' : 'Hide all steps'),
        ),
      ),
      TrashMenuItem(
        onConfirmed: switch (w.conversationId) {
          final id? when !w.busy => () => _trash(id),
          _ => null,
        },
      ),
    ],
  );

  Widget _chat(BuildContext context, bool wide) => Column(
    children: [
      _header(context, wide),
      ..._transcript(context),
      Expanded(
        child: Column(
          children: [
            Expanded(
              child: Align(
                alignment: Alignment.topCenter,
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 764),
                  child: ConversationMessages(
                    workspace: w,
                    controller: input.messages,
                    onSelected: widget.onConversationChosen,
                    folds: folds,
                    askAgain: input.asking ? null : _askAgain,
                    say: _say,
                    empty: NewConversation(
                      input,
                      list,
                      recent: !wide,
                      onChoose: _choose,
                    ),
                    downloads: widget.downloads,
                  ),
                ),
              ),
            ),
            Align(
              alignment: Alignment.bottomCenter,
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 768),
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(12, 8, 12, 12),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    spacing: 8,
                    children: [
                      if (_notice != null) _noticeLine(),
                      Composer(
                        input,
                        widget.capture,
                        widget.actions,
                        modelMenu: _model,
                        say: _say,
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    ],
  );

  /// Desktop only. The transcript of a YouTube video in the active Browser
  /// tab opens above the conversation, which keeps the lower half.
  List<Widget> _transcript(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final browser = w.active?.page?.browser;
    final pane = input.transcriptPane;
    if (!input.transcriptShown) return const [];
    // The bar and pane form one inset card with a gap below and an accent
    // border, so the transcript reads as apart from the conversation's text;
    // the theme's line colour was too faint to show the edge.
    final card = Container(
      margin: const EdgeInsets.fromLTRB(10, 10, 10, 6),
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(
        color: colors.surfaceContainerHigh,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: colors.primary.withValues(alpha: .6)),
      ),
      child: Column(
        children: [
          TranscriptBar(
            open: layout.transcriptOpen,
            onToggle: layout.toggleTranscript,
          ),
          if (pane != null)
            Expanded(
              child: TranscriptPane(
                key: ValueKey(pane),
                browser: browser!,
                onSelected: input.transcriptSelected,
              ),
            ),
        ],
      ),
    );
    return [pane == null ? card : Expanded(child: card)];
  }
}

/// A short notice about what the user just did.
class _Notice extends StatelessWidget {
  const _Notice(this.text, {required this.undo, required this.onDismiss});
  final String text;
  final VoidCallback? undo;
  final VoidCallback onDismiss;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsetsDirectional.fromSTEB(14, 6, 6, 6),
      decoration: BoxDecoration(
        color: colors.onSurface,
        borderRadius: BorderRadius.circular(10),
      ),
      child: Row(
        spacing: 8,
        children: [
          Expanded(
            child: Semantics(
              liveRegion: true,
              child: Text(
                text,
                style: TextStyle(
                  fontSize: 13,
                  height: 20 / 13,
                  color: colors.surface,
                ),
              ),
            ),
          ),
          if (undo case final undo?)
            TextButton(
              onPressed: undo,
              style: TextButton.styleFrom(foregroundColor: colors.surface),
              child: const Text('Undo'),
            ),
          IconButton(
            tooltip: 'Dismiss',
            color: colors.surface,
            icon: const Icon(Icons.close, size: 16),
            onPressed: onDismiss,
          ),
        ],
      ),
    );
  }
}
