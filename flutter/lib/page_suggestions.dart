// What the agent, or Relay after a forget, suggests changing on a project's
// page, shown line by line.
import 'package:material_ui/material_ui.dart';

/// The lines to take out of [before] and put in to make it [after], in the
/// order they stand. The lines that stay are left out.
List<({bool added, String text})> changedLines(String before, String after) {
  List<String> lines(String page) => page.isEmpty ? const [] : page.split('\n');
  final a = lines(before), b = lines(after);
  // The most lines a[i..] and b[j..] have in common, in order.
  final common = [
    for (var i = 0; i <= a.length; i++) List.filled(b.length + 1, 0),
  ];
  for (var i = a.length - 1; i >= 0; i--) {
    for (var j = b.length - 1; j >= 0; j--) {
      common[i][j] = a[i] == b[j]
          ? common[i + 1][j + 1] + 1
          : common[i + 1][j] >= common[i][j + 1]
          ? common[i + 1][j]
          : common[i][j + 1];
    }
  }
  final changes = <({bool added, String text})>[];
  var i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] == b[j]) {
      i++;
      j++;
    } else if (j == b.length ||
        (i < a.length && common[i + 1][j] >= common[i][j + 1])) {
      changes.add((added: false, text: a[i++]));
    } else {
      changes.add((added: true, text: b[j++]));
    }
  }
  return changes;
}

/// The suggested page, as the changes it makes to [page], with what the user
/// can do about it.
class SuggestionCard extends StatelessWidget {
  const SuggestionCard({
    super.key,
    required this.page,
    required this.suggestion,
    required this.takesOutForgotten,
    required this.onAccept,
    required this.onEdit,
    required this.onDismiss,
  });
  final String page, suggestion;

  /// Whether it only takes out lines that still say what the user forgot.
  final bool takesOutForgotten;

  /// Null while one of them is under way.
  final VoidCallback? onAccept, onEdit, onDismiss;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), colors = theme.colorScheme;
    final put = theme.brightness == Brightness.dark
        ? Colors.green.shade300
        : Colors.green.shade800;
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: colors.primary.withValues(alpha: .08),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: colors.primary),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 8,
        children: [
          Row(
            spacing: 8,
            children: [
              Icon(
                takesOutForgotten ? forgottenIcon : suggestionIcon,
                size: 18,
                color: colors.primary,
              ),
              Expanded(
                child: Text(
                  takesOutForgotten
                      ? 'The page may still say what you forgot'
                      : 'The agent suggests a change',
                  style: theme.textTheme.titleSmall,
                ),
              ),
            ],
          ),
          for (final (:added, :text) in changedLines(page, suggestion))
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              spacing: 8,
              children: [
                Padding(
                  padding: const EdgeInsets.only(top: 2),
                  child: Icon(
                    added ? Icons.add : Icons.remove,
                    size: 16,
                    color: added ? put : colors.error,
                    semanticLabel: added ? 'Added' : 'Removed',
                  ),
                ),
                Expanded(
                  child: Text(
                    text,
                    style: TextStyle(color: added ? put : colors.error),
                  ),
                ),
              ],
            ),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              FilledButton(
                onPressed: onAccept,
                child: Text(takesOutForgotten ? 'Take out' : 'Accept'),
              ),
              OutlinedButton(
                onPressed: onEdit,
                child: const Text('Edit first'),
              ),
              TextButton(
                onPressed: onDismiss,
                child: Text(takesOutForgotten ? 'Keep' : 'Dismiss'),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

const suggestionIcon = Icons.rate_review_outlined;
const forgottenIcon = Icons.playlist_remove;
