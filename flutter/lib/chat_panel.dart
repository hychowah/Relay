import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'agent_steps.dart';
import 'area_capture.dart';
import 'chat_composer.dart';
import 'chat_dock.dart';
import 'conversation_history.dart';
import 'conversation_view.dart';
import 'pages/pages.dart';
import 'projects.dart';
import 'relay_records.dart';
import 'transcript_pane.dart';
import 'workspace.dart';
import 'workspace_menu.dart';
import 'workspace_style.dart';

/// The chat panel: the conversation's header, the transcript card, the
/// messages, a notice and the message box. What outlives it, as it unmounts
/// while chat is closed, is in [input].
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

  /// Desktop only. Saves images the agent copied into the chat.
  final BrowserDownloads? downloads;

  @override
  State<ChatPanel> createState() => _ChatPanelState();
}

class _ChatPanelState extends State<ChatPanel> {
  final _options = MenuController(), _model = MenuController();
  final _keys = FocusNode(debugLabel: 'Chat panel', skipTraversal: true);
  String? _notice;
  Timer? _hush;
  Workspace get w => widget.workspace;
  ChatInput get input => widget.input;
  ChatLayout get layout => widget.layout;
  StepFolds get folds => widget.folds;

  @override
  void dispose() {
    _hush?.cancel();
    _keys.dispose();
    super.dispose();
  }

  /// Shows [notice] above the message box for six seconds, or none.
  void _say(String? notice) {
    // A correction can end after the chat was closed.
    if (!mounted) return;
    _hush?.cancel();
    setState(() => _notice = notice);
    if (notice != null) {
      _hush = Timer(const Duration(seconds: 6), () => _say(null));
    }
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

  /// Esc closes an open menu, else stops the reply. While the input method
  /// composes, the key is its own.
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
      child: Column(
        children: [
          Container(
            padding: const EdgeInsets.fromLTRB(18, 12, 10, 12),
            decoration: BoxDecoration(
              border: Border(bottom: BorderSide(color: colors.outline)),
            ),
            child: Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        w.snapshot?.conversation?.title ?? 'Conversation',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          fontSize: 14,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                      const SizedBox(height: 3),
                      Row(
                        children: [
                          Flexible(
                            child: Text(
                              w.activeBot?['name'] as String? ??
                                  'Personal workspace',
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontSize: 11,
                                color: colors.onSurfaceVariant,
                              ),
                            ),
                          ),
                          const SizedBox(width: 8),
                          Flexible(
                            child: ProjectButton(
                              w,
                              widget.onConversationChosen,
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
                IconButton(
                  tooltip: 'Conversation history',
                  onPressed: w.sending
                      ? null
                      : () => showWorkspaceDialog<void>(
                          context: context,
                          builder: (_) => ConversationHistory(
                            workspace: w,
                            onSelected: widget.onConversationChosen,
                          ),
                        ),
                  icon: const Icon(Icons.history_rounded),
                ),
                IconButton(
                  tooltip: 'New conversation',
                  onPressed: w.sending ? null : widget.onNewConversation,
                  icon: const Icon(Icons.edit_square, size: 17),
                ),
                MenuAnchor(
                  controller: _options,
                  animated: !MediaQuery.disableAnimationsOf(context),
                  builder: (context, controller, child) => IconButton(
                    tooltip: 'Conversation options',
                    onPressed: () => controller.isOpen
                        ? controller.close()
                        : controller.open(),
                    icon: const Icon(Icons.more_horiz),
                  ),
                  menuChildren: [
                    actionItem(
                      widget.actions,
                      WorkspaceAction.forward,
                      'Forward conversation',
                      Icons.forward_to_inbox_outlined,
                      enabled:
                          w.conversationId != null &&
                          !w.busy &&
                          w.bots.isNotEmpty,
                    ),
                    MenuItemButton(
                      leadingIcon: const Icon(Icons.unfold_more, size: 17),
                      onPressed: () {
                        w.recorder.action(
                          layout.only
                              ? 'show workspace'
                              : 'expand conversation',
                        );
                        layout.toggleOnly();
                      },
                      child: Text(
                        layout.only ? 'Show workspace' : 'Expand conversation',
                      ),
                    ),
                    ListenableBuilder(
                      listenable: folds,
                      builder: (context, _) => MenuItemButton(
                        leadingIcon: const Icon(Icons.checklist, size: 17),
                        onPressed: () => folds.hideAll(!folds.allHidden),
                        child: Text(
                          folds.allHidden ? 'Show all steps' : 'Hide all steps',
                        ),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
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
                          if (_notice case final notice?)
                            _Notice(notice, onDismiss: () => _say(null)),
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
      ),
    );
  }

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
  const _Notice(this.text, {required this.onDismiss});
  final String text;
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
