import 'package:material_ui/material_ui.dart';

/// The report draft and its disclosure share the same capture details.
class ReportDescription extends StatefulWidget {
  const ReportDescription({
    super.key,
    required this.request,
    required this.eventCount,
    required this.hasScreenshot,
    required this.hasConversation,
    required this.pictures,
    required this.background,
    required this.onChanged,
  });
  final bool request, hasScreenshot, hasConversation;

  /// Whether the events were kept in the background, not recorded.
  final bool background;
  final int eventCount, pictures;
  final ValueChanged<String>? onChanged;

  @override
  State<ReportDescription> createState() => _ReportDescriptionState();
}

class _ReportDescriptionState extends State<ReportDescription> {
  bool showEvidence = false;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final count = widget.eventCount;
    final request = widget.request;
    final evidence = [
      (
        Icons.timeline,
        '${count == 1 ? '1 event' : '$count events'}'
            '${widget.background ? ' · Last 2 minutes' : ''}',
        widget.background
            ? 'what happened in the last 2 minutes, without the text you typed'
            : 'the recorded events',
      ),
      if (widget.pictures case final pages when pages > 0)
        (
          Icons.burst_mode_outlined,
          pages == 1 ? '1 page picture' : '$pages page pictures',
          'pictures of the pages shown in that time',
        ),
      if (widget.hasScreenshot)
        (Icons.image_outlined, 'Screenshot', 'a screenshot of this window'),
      if (widget.hasConversation)
        (
          Icons.chat_bubble_outline,
          'Conversation',
          'the server copy of this conversation',
        ),
    ];
    final question = request
        ? 'What would you like to change?'
        : 'What went wrong?';
    Widget item(IconData icon, String label) => Row(
      mainAxisSize: MainAxisSize.min,
      spacing: 5,
      children: [
        Icon(icon, size: 15),
        Text(label, style: theme.textTheme.bodySmall),
      ],
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(question, style: theme.textTheme.titleMedium),
        const SizedBox(height: 7),
        DecoratedBox(
          decoration: BoxDecoration(
            color: colors.surfaceContainerHighest,
            border: Border.all(color: colors.outline),
            borderRadius: BorderRadius.circular(11),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Semantics(
                label: question,
                child: TextField(
                  autofocus: true,
                  enabled: widget.onChanged != null,
                  minLines: 2,
                  maxLines: 6,
                  onChanged: widget.onChanged,
                  decoration: InputDecoration(
                    filled: false,
                    enabledBorder: InputBorder.none,
                    disabledBorder: InputBorder.none,
                    contentPadding: const EdgeInsets.symmetric(
                      horizontal: 13,
                      vertical: 12,
                    ),
                    hintText: request
                        ? 'What should change and why?'
                        : 'What did you expect, and what happened instead?',
                  ),
                ),
              ),
              const Divider(),
              Semantics(
                expanded: showEvidence,
                button: true,
                child: InkWell(
                  onTap: () => setState(() => showEvidence = !showEvidence),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 12,
                      vertical: 10,
                    ),
                    child: Row(
                      children: [
                        Expanded(
                          child: Wrap(
                            spacing: 14,
                            runSpacing: 6,
                            children: [
                              for (final (icon, label, _) in evidence)
                                item(icon, label),
                            ],
                          ),
                        ),
                        Icon(
                          showEvidence ? Icons.expand_less : Icons.expand_more,
                        ),
                      ],
                    ),
                  ),
                ),
              ),
              if (showEvidence)
                Padding(
                  padding: const EdgeInsets.fromLTRB(12, 0, 12, 12),
                  child: Text(
                    'Relay saves ${evidence.map((item) => item.$3).join(', ')}. The report may contain private information.',
                    style: theme.textTheme.bodySmall,
                  ),
                ),
            ],
          ),
        ),
      ],
    );
  }
}
