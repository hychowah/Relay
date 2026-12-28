// Desktop only. The permission for a comparison with a real model: what would
// leave this computer, the one button that allows it, and what came of it.
import 'package:material_ui/material_ui.dart';

import 'comparison_words.dart';
import 'test_case_parts.dart';
import 'version_names.dart';

/// Shown while the comparison waits. Only a press on the button allows it, and
/// only with a limit that the user typed.
class AskPermission extends StatefulWidget {
  const AskPermission(
    this.seen, {
    super.key,
    required this.known,
    required this.busy,
    required this.onAllow,
  });
  final Compared seen;

  /// Whether [seen] is what Relay said last.
  final bool known;

  /// Relay is being asked.
  final bool busy;

  /// Allows it with this limit in US dollars.
  final void Function(double maxUsd) onAllow;
  @override
  State<AskPermission> createState() => _AskPermissionState();
}

class _AskPermissionState extends State<AskPermission> {
  final limit = TextEditingController();

  @override
  void dispose() {
    limit.dispose();
    super.dispose();
  }

  /// The limit that is typed, or null when it is none. With cents at most, so
  /// that 1,000 is not taken for 1.
  double? get maxUsd {
    final text = limit.text.trim();
    if (!RegExp(r'^\d{1,6}([.,]\d{1,2})?$').hasMatch(text)) return null;
    final usd = double.parse(text.replaceFirst(',', '.'));
    return usd > 0 ? usd : null;
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), seen = widget.seen, usd = maxUsd;
    final asked = seen.permission!, provider = asked['provider'] as String;
    final cases = plural(asked['cases'] as int, 'test case');
    Widget part(String title, List<Widget> children) => Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 4,
      children: [
        Text(title, style: theme.textTheme.titleSmall),
        ...children,
      ],
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 14,
      children: [
        const Notice(
          Icons.lock_outline,
          'This comparison waits for your permission.',
          'Nothing has left this computer yet.',
        ),
        const Text('If you allow it, Relay sends private text to a company.'),
        part('To', [
          Text(
            '$provider, for the model ${(asked['models'] as List).join(' and ')}',
          ),
        ]),
        part('For', [
          Text(cases),
          for (final (index, side) in seen.sides.indexed)
            Row(
              spacing: 8,
              children: [
                VersionLetter(index),
                Expanded(
                  child: Text(
                    side['provider'] == null
                        ? 'sends nothing'
                        : 'tries each test case ${plural(side['times'] as int, 'time')}',
                  ),
                ),
              ],
            ),
        ]),
        part('What is sent of each test case', [
          for (final line in (asked['sends'] as List).cast<String>())
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              spacing: 8,
              children: [
                const Icon(Icons.north_east, size: 16),
                Expanded(child: Text(line)),
              ],
            ),
        ]),
        part('Spend at most, in US dollars', [
          Align(
            alignment: Alignment.centerLeft,
            child: SizedBox(
              width: 180,
              child: Semantics(
                label: 'Spend at most, in US dollars',
                child: TextField(
                  controller: limit,
                  readOnly: widget.busy,
                  decoration: const InputDecoration(prefixText: '\$ '),
                  onChanged: (_) => setState(() {}),
                  // Enter does nothing here: only the button allows it.
                  onEditingComplete: () {},
                ),
              ),
            ),
          ),
          Text(
            'While a request is under way, Relay holds back the most that it can cost, so a small limit can end the comparison early.',
            style: theme.textTheme.bodySmall,
          ),
        ]),
        Text(
          'The permission is for this comparison only, and ends with it at the latest. You can stop it here at any time.',
          style: theme.textTheme.bodySmall,
        ),
        Align(
          alignment: Alignment.centerLeft,
          child: FilledButton.icon(
            onPressed: usd == null || widget.busy || !widget.known
                ? null
                : () => widget.onAllow(usd),
            icon: const Icon(Icons.north_east, size: 16),
            label: Text(
              widget.busy
                  ? 'Asking Relay…'
                  : !widget.known
                  ? 'Relay must answer first'
                  : usd == null
                  ? limit.text.isEmpty
                        ? 'Type a limit first'
                        : 'Type dollars and cents only'
                  : 'Send $cases to $provider, for at most ${_dollars(usd)}',
            ),
          ),
        ),
      ],
    );
  }
}

/// Such as "$0.50" or "$0.005", with at least two decimals.
String _dollars(num usd) =>
    '\$${usd.toStringAsFixed(4).replaceFirst(RegExp(r'0{1,2}$'), '')}';

/// What was sent and spent, and why nothing more is.
class PermissionLine extends StatelessWidget {
  const PermissionLine(this.seen, {super.key});
  final Compared seen;

  @override
  Widget build(BuildContext context) {
    final asked = seen.permission!, allowed = asked['allowed'];
    if (allowed == null) {
      return const Notice(
        Icons.lock_outline,
        'Nobody allowed it,',
        'so nothing was sent.',
      );
    }
    final why = asked['ended'], holds = asked['state'] == 'given';
    final most = _dollars(allowed['maxUsd'] as num);
    return Notice(
      holds ? Icons.lock_open : Icons.lock_outline,
      holds ? 'You allowed it.' : _whyEnded(why),
      '${allowed['used'] == 0 ? (holds ? 'Nothing was sent yet. At most $most may be spent.' : 'Nothing was sent.') : '${asked['provider']} was asked for ${(asked['models'] as List).join(' and ')}: spent \$${(asked['spentUsd'] as num).toStringAsFixed(4)} of at most $most, on ${allowed['used']} of ${plural(allowed['cases'] as int, 'test case')}.'}'
      '${why == 'limit' ? ' To go on, start a new comparison with a higher limit.' : ''}',
      good: holds || why == 'over',
    );
  }
}

/// Why a permission holds no more.
String _whyEnded(Object? why) => switch (why) {
  'limit' =>
    'It stopped, because the next request could have gone past the limit.',
  'refused' => 'It stopped, because Relay could not reach the provider.',
  'forgotten' => 'It stopped, because something was forgotten.',
  'restart' => 'It stopped, because Relay was started again.',
  'over' => 'The permission ended with the comparison.',
  'unlisted' => 'It stopped, because a version wanted to send something that is not on the list of what may leave. That was not sent.',
  'idle' =>
    'It stopped, because nothing had come from its command for 20 minutes.',
  _ => 'The permission holds no more.',
};
