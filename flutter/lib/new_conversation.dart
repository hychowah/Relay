// What the panel shows before a chat's first message.
import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';

import 'chat_composer.dart';
import 'conversation_list.dart';
import 'workspace_style.dart';

/// Questions that fit any page, so none of them can be wrong about this one.
const _suggestedQuestions = [
  'Summarize this page',
  'What matters most on this page?',
  'Explain this page in simple words',
];

/// A chat without messages: what Relay will get with the first one, questions
/// to start with, and, with [recent], the last conversations. Stands at the
/// foot, next to the message box.
class NewConversation extends StatefulWidget {
  const NewConversation(
    this.input,
    this.list, {
    super.key,
    required this.recent,
    required this.onChoose,
  });
  final ChatInput input;
  final ConversationList list;
  final bool recent;
  final ValueChanged<String> onChoose;
  @override
  State<NewConversation> createState() => _NewConversationState();
}

class _NewConversationState extends State<NewConversation> {
  @override
  void initState() {
    super.initState();
    widget.list.watch();
  }

  @override
  void dispose() {
    widget.list.unwatch();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), colors = theme.colorScheme;
    final input = widget.input, w = input.workspace;
    final page = input.page;
    final muted = TextStyle(
      fontSize: 13,
      height: 20 / 13,
      color: colors.onSurfaceVariant,
    );
    return LayoutBuilder(
      builder: (context, size) => SingleChildScrollView(
        reverse: true,
        padding: const EdgeInsets.fromLTRB(12, 24, 12, 12),
        child: ConstrainedBox(
          constraints: BoxConstraints(
            minHeight: math.max(0, size.maxHeight - 36),
          ),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.end,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (widget.recent)
                ListenableBuilder(
                  listenable: widget.list,
                  builder: (context, _) {
                    final recent = widget.list.recent;
                    if (recent.isEmpty) return const SizedBox.shrink();
                    return Padding(
                      padding: const EdgeInsets.only(bottom: 28),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Padding(
                            padding: const EdgeInsets.fromLTRB(10, 0, 10, 4),
                            child: Semantics(
                              header: true,
                              child: Text(
                                'Recent conversations',
                                style: muted.copyWith(
                                  fontWeight: FontWeight.w500,
                                ),
                              ),
                            ),
                          ),
                          for (final item in recent)
                            _row(
                              theme,
                              item.title ?? 'New conversation',
                              switch (DateTime.tryParse(item.createdAt ?? '')) {
                                final at? => Text(
                                  timeAgo(at),
                                  style: muted.copyWith(fontSize: 12),
                                ),
                                null => null,
                              },
                              w.busy || widget.list.working
                                  ? null
                                  : () => widget.onChoose(item.id),
                            ),
                        ],
                      ),
                    );
                  },
                ),
              Padding(
                padding: const EdgeInsets.fromLTRB(10, 0, 10, 12),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  spacing: 4,
                  children: [
                    Semantics(
                      header: true,
                      child: Text(
                        page == null ? 'Ask Relay' : 'Ask about $page',
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          fontSize: 20,
                          height: 28 / 20,
                          fontWeight: FontWeight.w600,
                          letterSpacing: -.3,
                        ),
                      ),
                    ),
                    Text(
                      page != null
                          ? 'Relay gets this page with your question.'
                          : input.pageLeftOut
                          ? 'The open page is left out. Turn it on below to ask '
                                'about it.'
                          : 'To ask about an app or a website, open it first.',
                      style: muted,
                    ),
                  ],
                ),
              ),
              if (page != null)
                for (final question in _suggestedQuestions)
                  _row(
                    theme,
                    question,
                    Icon(
                      Icons.arrow_upward_rounded,
                      size: 16,
                      color: colors.onSurfaceVariant,
                    ),
                    w.busy ? null : () => input.ask(question),
                  ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _row(
    ThemeData theme,
    String text,
    Widget? end,
    VoidCallback? onPressed,
  ) => TextButton(
    onPressed: onPressed,
    style: TextButton.styleFrom(
      foregroundColor: theme.colorScheme.onSurface,
      minimumSize: Size(0, pressHeight(theme, 40)),
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      visualDensity: VisualDensity.standard,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
    ),
    child: Row(
      spacing: 10,
      children: [
        Expanded(
          child: Text(
            text,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w400),
          ),
        ),
        ?end,
      ],
    ),
  );
}
