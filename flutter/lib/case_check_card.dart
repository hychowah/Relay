// Desktop only. One question of a test case as the user reviews it.
import 'package:material_ui/material_ui.dart';

import 'case_form.dart';
import 'case_story.dart';
import 'relay_api.dart';
import 'test_case_parts.dart';
import 'workspace_style.dart';

/// One question with its right and wrong answers, to tick, edit or remove.
class CheckCard extends StatelessWidget {
  const CheckCard({
    super.key,
    required this.seen,
    required this.check,
    required this.counts,
    required this.onTick,
    required this.onEdit,
    required this.onRemove,
  });
  final SeenCase seen;
  final Json check;
  final bool counts;
  final void Function(bool on)? onTick;
  final VoidCallback? onEdit, onRemove;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), colors = theme.colorScheme;
    final small = theme.textTheme.bodySmall!;
    final asked = seen.question(check);
    Widget line(IconData icon, Color? color, String label, String text) => Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 7,
      children: [
        Padding(
          padding: const EdgeInsets.only(top: 2),
          child: Icon(icon, size: 16, color: color),
        ),
        Expanded(
          child: Text.rich(
            TextSpan(
              children: [
                TextSpan(text: label),
                TextSpan(
                  text: text,
                  style: const TextStyle(fontWeight: FontWeight.w600),
                ),
              ],
            ),
          ),
        ),
      ],
    );
    Iterable<Widget> answer(Json fact, {required bool right}) sync* {
      final value = seen.fact(fact);
      if (value['unavailable'] != null) {
        yield line(
          Icons.bookmark_remove_outlined,
          null,
          right
              ? 'The right value is no longer in memory.'
              : 'A wrong value is no longer in memory.',
          '',
        );
        return;
      }
      yield right
          ? line(
              Icons.check_circle,
              colors.right,
              'Right: ',
              value['content'] as String,
            )
          : line(
              Icons.cancel,
              colors.error,
              'Wrong: ',
              value['content'] as String,
            );
      yield Padding(
        padding: const EdgeInsets.only(left: 23),
        child: Text(placeOf(seen, value), style: small),
      );
    }

    final source = check['source'] == null
        ? null
        : seen.message(check['source']);
    return CaseCard(
      children: [
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (counts)
              Padding(
                padding: const EdgeInsets.only(right: 8),
                child: Checkbox(
                  semanticLabel: 'This is correct',
                  value: check['verified'] == true,
                  onChanged: onTick == null ? null : (on) => onTick!(on!),
                ),
              ),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    checkRoles[check['role']] ?? '${check['role']}',
                    style: small,
                  ),
                  Text(
                    asked['unavailable'] == null
                        ? asked['text'] as String
                        : whyNoText(asked['unavailable']),
                    maxLines: 4,
                    overflow: TextOverflow.ellipsis,
                  ),
                  if (asked.containsKey('projectId'))
                    Row(
                      spacing: 4,
                      children: [
                        const Icon(Icons.inventory_2_outlined, size: 13),
                        Flexible(
                          child: Text(
                            seen.project(asked['projectId']),
                            style: small,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                      ],
                    ),
                ],
              ),
            ),
            IconButton(
              tooltip: 'Edit',
              onPressed: onEdit,
              icon: const Icon(Icons.edit_outlined, size: 17),
            ),
            ConfirmDeleteButton(
              tooltip: 'Remove this question',
              label: 'Remove',
              onConfirmed: onRemove,
            ),
          ],
        ),
        if (check['expects'] case final Json fact)
          ...answer(fact, right: true)
        else
          line(
            Icons.bookmark_remove_outlined,
            null,
            'Right: ',
            'nothing should be saved from this message',
          ),
        if (source != null && source['unavailable'] == null)
          Padding(
            padding: const EdgeInsets.only(left: 23),
            child: Text(
              'You said on ${shortTime(source['at'] as String)}: “${source['text']}”',
              style: small,
              maxLines: 3,
              overflow: TextOverflow.ellipsis,
            ),
          ),
        for (final fact in check['forbids'] as List)
          ...answer(fact as Json, right: false),
        if (check['from'] != null)
          Text('Counts from ${check['from']}', style: small),
        if (!counts)
          Text(
            'This question does not count any more, because something it needs can no longer be used.',
            style: small.copyWith(color: colors.late),
          ),
      ],
    );
  }
}
