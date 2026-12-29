// Desktop only. One test case of a comparison: folded with the results of each
// version, and unfolded with each question, the times and the costs.
import 'package:material_ui/material_ui.dart';

import '../relay_api.dart';
import 'asked_and_given.dart';
import 'compared.dart';
import 'comparison_words.dart';
import 'test_case_parts.dart';
import 'version_names.dart';

class ComparedCase extends StatelessWidget {
  const ComparedCase({
    super.key,
    required this.seen,
    required this.item,
    required this.title,
    required this.found,
    required this.projects,
    required this.open,
    required this.onToggle,
    required this.onJudge,
  });
  final Compared seen;
  final Json item;

  /// The question, or null when it cannot be shown.
  final String? title;

  /// What each try found, by its id, once it is read.
  final Map<String, List<Json>> found;
  final Map<String, String> projects;
  final bool open;
  final VoidCallback onToggle;
  final void Function(ToJudge result, String verdict) onJudge;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), colors = theme.colorScheme;
    final small = theme.textTheme.bodySmall!;
    final unavailable = item['unavailable'];
    final tries = Compared.tries(item);
    final waits = unavailable == null && seen.isUnderWay(item);
    // While some version still tries it, nobody is told what another one did:
    // a result can come to be judged.
    final shown = unavailable == null && !waits;
    final different = shown && seen.isDifferent(item);
    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(
        border: Border.all(color: colors.outline),
        borderRadius: BorderRadius.circular(10),
      ),
      child: IntrinsicHeight(
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Container(width: 4, color: different ? colors.primary : null),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  InkWell(
                    onTap: shown ? onToggle : null,
                    child: Padding(
                      padding: const EdgeInsets.all(10),
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        spacing: 10,
                        children: [
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              spacing: 5,
                              children: [
                                Text(
                                  unavailable != null
                                      ? 'This test case cannot be used now'
                                      : title ?? 'The question can no longer be shown',
                                  maxLines: 2,
                                  overflow: TextOverflow.ellipsis,
                                ),
                                if (unavailable != null)
                                  Text(whyNoResults(unavailable), style: small)
                                else if (waits)
                                  Text(
                                    'Not finished yet: ${tries.where((tried) => tried['status'] == 'done').length} of ${plural(tries.length, 'try', 'tries')} done.',
                                    style: small,
                                  )
                                else
                                  for (final (side, _) in seen.sides.indexed)
                                    Row(
                                      spacing: 8,
                                      children: [
                                        VersionLetter(side),
                                        Expanded(
                                          child: _summary(context, side),
                                        ),
                                      ],
                                    ),
                              ],
                            ),
                          ),
                          if (different)
                            Text(
                              'Different',
                              style: small.copyWith(color: colors.primary),
                            ),
                          if (shown)
                            Icon(open ? Icons.expand_less : Icons.expand_more),
                        ],
                      ),
                    ),
                  ),
                  if (open && shown)
                    Padding(
                      padding: const EdgeInsets.fromLTRB(10, 0, 10, 12),
                      child: _unfolded(context),
                    ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  List<Json> _triesOf(int side) => [
    for (final tried in Compared.tries(item))
      if (tried['side'] == side) tried,
  ];

  /// The results of one version, each kind with its number.
  Widget _summary(BuildContext context, int side) {
    final colors = Theme.of(context).colorScheme;
    final tries = _triesOf(side);
    final results = [
      for (final tried in tries)
        for (final check in Compared.checks(tried)) check['result'],
    ];
    final others = [
      for (final tried in tries)
        if (tried['status'] != 'done') tryState(tried['status']),
    ];
    final missing = (seen.sides[side]['times'] as int) - tries.length;
    return Wrap(
      spacing: 12,
      children: [
        for (final result in {
          ...resultOrder.where(results.contains),
          ...results,
        })
          _looked(
            resultLook(result, colors),
            (word) => '${results.where((one) => one == result).length} $word',
          ),
        if (results.isEmpty && others.isEmpty && missing == 0)
          const Text('No result that still holds'),
        for (final state in {...others})
          Text(switch (others.where((one) => one == state).length) {
            1 => state,
            final count => '$state ($count)',
          }),
        if (missing > 0) Text('${plural(missing, 'try', 'tries')} gone since'),
      ],
    );
  }

  Widget _looked(
    ({IconData icon, Color? color, String word}) look,
    String Function(String word) text,
  ) => Row(
    mainAxisSize: MainAxisSize.min,
    spacing: 4,
    children: [
      Icon(look.icon, size: 15, color: look.color),
      Flexible(child: Text(text(look.word))),
    ],
  );

  Widget _unfolded(BuildContext context) {
    final small = Theme.of(context).textTheme.bodySmall!;
    final counted = Compared.counted(item), tries = Compared.tries(item);
    final ids = {
      for (final tried in tries)
        for (final check in Compared.checks(tried)) check['id'] as String,
    };
    final done = tries.where((tried) => tried['status'] == 'done');
    final read = done.every((tried) => found.containsKey(tried['attempt']));
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 10,
      children: [
        if (done.length < seen.times)
          Text(
            'This test case does not count, because not every version has tried it to the end.',
            style: small,
          ),
        if (!read)
          const LinearProgressIndicator()
        else
          for (final id in ids)
            _check(
              context,
              id,
              counts: item['counted'] == null || counted.contains(id),
            ),
        for (final (side, _) in seen.sides.indexed) _times(context, side),
        if (done.isNotEmpty)
          Text(switch (item['chatSearch']) {
            true => 'A search of the chats finds the message that decided it.',
            false => 'A search of the chats does not find the message that decided it.',
            _ => 'Nobody has named the message that decided it.',
          }, style: small),
      ],
    );
  }

  Json? _foundFor(Json tried, String check) =>
      found[tried['attempt']]?.where((one) => one['id'] == check).firstOrNull;

  Widget _check(BuildContext context, String id, {required bool counts}) {
    final colors = Theme.of(context).colorScheme;
    final small = Theme.of(context).textTheme.bodySmall!;
    final tries = [
      for (final tried in Compared.tries(item))
        if (Compared.checks(tried).where((one) => one['id'] == id).firstOrNull
            case final check?)
          (tried: tried, check: check),
    ];

    /// Which of several times this was.
    String time(Json tried) {
      final all = _triesOf(tried['side'] as int);
      return all.length > 1 ? 'Time ${all.indexOf(tried) + 1}: ' : '';
    }

    final asked = tries.map((one) => _foundFor(one.tried, id)).nonNulls;
    return CaseCard(
      children: [
        if (asked.firstOrNull case final first?)
          AskedAndExpected(first, projects, role: tries.first.check['role']),
        if (!counts)
          Text(
            'This question does not count here, because not every version has a result for it.',
            style: small,
          ),
        for (final (side, _) in seen.sides.indexed) ...[
          const Divider(height: 16),
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            spacing: 8,
            children: [
              VersionLetter(side),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  spacing: 6,
                  children: [
                    if (seen.results(item, side, id) case final results
                        when results.length > 1)
                      Text(
                        'right ${results.where((one) => one == 'right').length} of ${results.length} times',
                        style: const TextStyle(fontWeight: FontWeight.w600),
                      ),
                    for (final one in tries)
                      if (one.tried['side'] == side) ...[
                        _looked(
                          resultLook(one.check['result'], colors),
                          (word) =>
                              '${time(one.tried)}$word${one.check['by'] == 'user' ? ', you said' : ''}',
                        ),
                        if (whatItTook(one.check) case final took?)
                          Text(took, style: small),
                        if (counts &&
                            (one.check['by'] == 'user' ||
                                one.check['result'] == 'to review'))
                          // Both stay where they are, so that a second press
                          // is not one on the other.
                          Wrap(
                            spacing: 8,
                            children: [
                              for (final verdict in const ['right', 'wrong'])
                                _verdict(
                                  verdict,
                                  chosen: one.check['result'] == verdict,
                                  result: (
                                    attempt: one.tried['attempt'] as String,
                                    check: id,
                                  ),
                                ),
                            ],
                          ),
                        if (_foundFor(one.tried, id) case final gave?)
                          WhatItGave(gave, projects),
                      ],
                    if (!tries.any((one) => one.tried['side'] == side))
                      Text(
                        _triesOf(side)
                                .where((tried) => tried['status'] != 'done')
                                .map((tried) => tryState(tried['status']))
                                .firstOrNull ??
                            'No result that still holds',
                      ),
                  ],
                ),
              ),
            ],
          ),
        ],
      ],
    );
  }

  Widget _verdict(
    String verdict, {
    required bool chosen,
    required ToJudge result,
  }) => Semantics(
    selected: chosen,
    child: OutlinedButton.icon(
      onPressed: () {
        if (!chosen) onJudge(result, verdict);
      },
      icon: chosen ? const Icon(Icons.check, size: 16) : null,
      label: Text('It is $verdict'),
    ),
  );

  /// The times and costs of one version, for each time that it tried.
  Widget _times(BuildContext context, int side) {
    final tries = _triesOf(side);
    final lines = [
      for (final (time, tried) in tries.indexed)
        if (tryTimes(tried) case final said when said.isNotEmpty)
          '${tries.length > 1 ? 'Time ${time + 1}: ' : ''}${said.join(' ')}',
    ];
    if (lines.isEmpty) return const SizedBox();
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 8,
      children: [
        VersionLetter(side),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            spacing: 4,
            children: [for (final line in lines) Text(line)],
          ),
        ),
      ],
    );
  }
}
