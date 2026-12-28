// Desktop only. What the user can decide about a test case.
import 'package:material_ui/material_ui.dart';

import 'case_story.dart';

class CaseDecisions extends StatelessWidget {
  const CaseDecisions({
    super.key,
    required this.seen,
    required this.busy,
    required this.onDecide,
  });
  final SeenCase seen;
  final bool busy;

  /// Hears the decision and the sentence that says it was made.
  final void Function(String decision, String said) onDecide;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), status = seen.data['status'];
    final ticked = seen.checks.any(
      (check) => check['verified'] == true && seen.counts(check),
    );
    Widget button(
      String decision,
      String label,
      String tooltip,
      String said, {
      IconData? icon,
      bool holds = false,
      bool on = true,
      bool filled = false,
      bool plain = false,
    }) {
      final press = busy || !on ? null : () => onDecide(decision, said);
      final text = Text(label);
      final image = icon == null ? null : Icon(icon, size: 16);
      return Tooltip(
        message: holds ? 'This is what you decided.' : tooltip,
        child: Semantics(
          selected: holds,
          child: holds
              ? OutlinedButton.icon(
                  onPressed: null,
                  style: OutlinedButton.styleFrom(
                    disabledForegroundColor: theme.colorScheme.primary,
                    disabledBackgroundColor: theme.colorScheme.primaryContainer,
                    side: BorderSide(color: theme.colorScheme.primary),
                  ),
                  icon: const Icon(Icons.check, size: 16),
                  label: text,
                )
              : filled
              ? FilledButton.icon(onPressed: press, icon: image, label: text)
              : plain
              ? TextButton.icon(onPressed: press, icon: image, label: text)
              : OutlinedButton.icon(onPressed: press, icon: image, label: text),
        ),
      );
    }

    final confirmed = status == 'confirmed';
    return Padding(
      padding: const EdgeInsets.fromLTRB(22, 10, 14, 12),
      child: Row(
        spacing: 8,
        children: [
          Expanded(
            child: Wrap(
              spacing: 8,
              runSpacing: 8,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                button(
                  'confirm',
                  'Confirm',
                  'Every comparison uses this test from now on.',
                  'Confirmed. Comparisons use that test from now on.',
                  filled: true,
                  on: ticked,
                  holds: confirmed && !seen.heldBack,
                ),
                button(
                  'keep',
                  'Hold back',
                  'Confirmed, but used only when you name it. Good for a last check of a change that you made with the other tests.',
                  'Confirmed and held back. That test is used only when you name it.',
                  icon: Icons.visibility_off_outlined,
                  on: ticked,
                  holds: confirmed && seen.heldBack,
                ),
                button(
                  'defer',
                  'Decide later',
                  'It stays in To review.',
                  'That test stays in To review.',
                  icon: Icons.schedule,
                  holds: status == 'deferred',
                ),
                button(
                  'dismiss',
                  'Dismiss',
                  'No use as a test. The mark on the answer stays.',
                  'Dismissed. That test is at the end of To review.',
                  plain: true,
                  holds: status == 'dismissed',
                ),
                if (!ticked)
                  Text(
                    'Tick a correct answer first',
                    style: theme.textTheme.bodySmall,
                  ),
              ],
            ),
          ),
          MenuAnchor(
            menuChildren: [
              MenuItemButton(
                leadingIcon: Icon(
                  status == 'withdrawn' ? Icons.check : Icons.undo,
                  size: 16,
                ),
                onPressed: busy || status == 'withdrawn'
                    ? null
                    : () => onDecide(
                        'withdraw',
                        'Withdrawn. That test is at the end of To review.',
                      ),
                child: const Text('Withdraw: the report was a mistake'),
              ),
            ],
            builder: (context, menu, _) => IconButton(
              tooltip: 'More decisions',
              onPressed: () => menu.isOpen ? menu.close() : menu.open(),
              icon: const Icon(Icons.more_horiz),
            ),
          ),
        ],
      ),
    );
  }
}
