// Desktop only. The totals of a comparison, and the test cases that are not in
// it. The numbers are the ones that Relay gives, as the command shows them.
import 'package:material_ui/material_ui.dart';

import 'case_words.dart';
import 'compared.dart';
import 'comparison_words.dart';
import 'test_case_parts.dart';
import 'version_names.dart';

class ComparisonTotals extends StatelessWidget {
  const ComparisonTotals(this.seen, {super.key});
  final Compared seen;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), colors = theme.colorScheme;
    final small = theme.textTheme.bodySmall!;
    final counted = seen.data['counted'] as int;
    final often = seen.sides.any((side) => side['times'] as int > 1);
    final again = seen.saysAgain;
    ({IconData icon, Color? color, String word}) look(String result) =>
        resultLook(result, colors);
    final rows = [
      (look('right'), 'Right', 'right', null),
      (look('wrong'), 'Wrong', 'wrong', null),
      (
        look('not ready'),
        'Not there yet',
        'notThere',
        again
            ? 'That version had not saved the value, or not yet, when the question was asked. This counts also where the answer was right.'
            : 'Memory did not have the value, as the check says it, when the answer was made. No search could have found it.',
      ),
      (
        look('out of reach'),
        'Out of reach',
        'outOfReach',
        '${again ? 'That version' : 'Memory'} had it, but only in another project or for another bot.',
      ),
      (look('to review'), 'To be judged', 'toReview', null),
      if (seen.sides.length > 1)
        (
          (icon: Icons.star_outline, color: colors.primary, word: ''),
          often
              ? 'Right more often than another'
              : 'Right where another was not',
          'better',
          often
              ? 'In the same check, another version was right less often.'
              : 'The other one was wrong, not there yet or out of reach.',
        ),
    ];
    final recorded = seen.sides.any((side) => side['model'] == 'recorded');
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 6,
      children: [
        Text(
          'Totals: ${plural(counted, 'check')} on ${plural(seen.cases.length, 'test case')}',
          style: theme.textTheme.titleMedium,
        ),
        if (counted == 0)
          Text(
            seen.running
                ? 'No result counts yet: a test case counts when every version has tried it to the end.'
                : 'No result counts. A test case counts when every version has tried it to the end and it can be used now.',
          ),
        if (often && counted > 0)
          Text(
            'Each time that a version tried a check counts by itself: ${[for (final (index, side) in seen.sides.indexed) '${versionLetter(index)} tried ${plural(side['times'] as int, 'time')}'].join(', ')}.',
            style: small,
          ),
        if (counted > 0)
          Table(
            columnWidths: {
              0: const FlexColumnWidth(),
              for (final (index, _) in seen.sides.indexed)
                index + 1: const FixedColumnWidth(64),
            },
            defaultVerticalAlignment: TableCellVerticalAlignment.middle,
            border: TableBorder(
              horizontalInside: BorderSide(color: colors.outline),
              bottom: BorderSide(color: colors.outline),
            ),
            children: [
              TableRow(
                children: [
                  const SizedBox(),
                  for (final (index, _) in seen.sides.indexed)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 6),
                      child: Center(child: VersionLetter(index)),
                    ),
                ],
              ),
              for (final (look, label, key, why) in rows)
                TableRow(
                  children: [
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 7),
                      child: Row(
                        spacing: 8,
                        children: [
                          Icon(look.icon, size: 17, color: look.color),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(label),
                                if (why != null) Text(why, style: small),
                              ],
                            ),
                          ),
                        ],
                      ),
                    ),
                    for (final (index, side) in seen.sides.indexed)
                      Text(
                        '${side[key]}',
                        semanticsLabel:
                            '$label, ${versionLetter(index)}: ${side[key]}',
                        textAlign: TextAlign.center,
                        style: theme.textTheme.titleMedium,
                      ),
                  ],
                ),
              TableRow(
                children: [
                  const Padding(
                    padding: EdgeInsets.symmetric(vertical: 7),
                    child: Row(
                      spacing: 8,
                      children: [
                        Icon(Icons.timer_outlined, size: 17),
                        Expanded(child: Text('Time that the command took')),
                      ],
                    ),
                  ),
                  for (final (index, _) in seen.sides.indexed)
                    Text(
                      inSeconds(seen.took(index)),
                      textAlign: TextAlign.center,
                    ),
                ],
              ),
            ],
          ),
        if (recorded)
          Text(
            'The model’s original calls were played back, so this does not show what a model would do with other instructions or other memories before it. Its answers are not judged.${seen.mixed ? ' Where the answer of a real model is judged beside them, that check makes no version better.' : ''}',
            style: small,
          ),
      ],
    );
  }
}

/// What is not in the comparison, and why.
class LeftOut extends StatelessWidget {
  const LeftOut(this.seen, {super.key});
  final Compared seen;

  @override
  Widget build(BuildContext context) {
    final out = seen.data['leftOut'] as Map<String, dynamic>;
    final lacks = seen.data['lacks'] as Map<String, dynamic>;
    final removed = seen.data['removed'] as int;
    int having(String status) => [
      for (final item in seen.cases)
        for (final tried in Compared.tries(item))
          if (tried['status'] == status) tried,
    ].length;
    final failed = having('failed'), ended = having('ended');
    const words = {
      'disputed': 'not confirmed',
      'unseen': 'held back',
      'excluded': 'taken out',
      'unavailable': 'cannot be used now',
    };
    final left = [
      for (final MapEntry(:key, :value) in out.entries)
        if (value as int > 0)
          key == 'incomplete'
              ? '$value ${value == 1 ? 'lacks something that it needs' : 'lack something that they need'}'
              : '$value ${words[key] ?? 'left out'}',
    ];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 4,
      children: [
        Text(
          'Not in this comparison',
          style: Theme.of(context).textTheme.titleMedium,
        ),
        Text(left.isEmpty ? 'No test case was left out.' : left.join(' · ')),
        if (lacks.isNotEmpty)
          Text(
            'What is lacking: ${[for (final MapEntry(:key, :value) in lacks.entries) '${whatItLacks(key)} ($value)'].join('; ')}.',
          ),
        if (failed > 0)
          Text(
            '${plural(failed, 'try', 'tries')} failed: that version did not manage the test case${seen.permission == null ? '' : ', or its model gave no answer'}.',
          ),
        if (ended > 0)
          Text(
            '${plural(ended, 'try', 'tries')} stopped early: the comparison ended${seen.permission == null ? '' : ', the permission did'}, or something that the test case uses changed.',
          ),
        if (removed > 0)
          Text(
            '${plural(removed, 'try', 'tries')} ${removed == 1 ? 'is' : 'are'} gone: something that ${removed == 1 ? 'it' : 'they'} used was forgotten or deleted.',
          ),
      ],
    );
  }
}
