// Desktop only. Workspace menu → Test cases: the private tests that Relay made
// of wrong answers, and the comparisons of versions of memory on them. All of
// it is private, so no request of it goes into a bug recording.
import 'dart:async';

import 'package:material_ui/material_ui.dart';

import 'relay_api.dart';
import 'test_case_parts.dart';
import 'version_names.dart';

enum _Part {
  review('To review', Icons.inbox_outlined),
  confirmed('Confirmed', Icons.check_circle_outline),
  comparisons('Comparisons', Icons.replay);

  const _Part(this.label, this.icon);
  final String label;
  final IconData icon;
}

/// The window with its three parts. While it is open it reads them again every
/// few seconds, so that a Forget or Trash elsewhere takes the text away here.
class TestCasesDialog extends StatefulWidget {
  const TestCasesDialog({super.key, required this.api});
  final RelayApi api;
  @override
  State<TestCasesDialog> createState() => _TestCasesDialogState();
}

class _TestCasesDialogState extends State<TestCasesDialog> {
  static const every = Duration(seconds: 5);
  _Part part = _Part.review;
  List<Json>? cases, comparisons;

  /// Why this Relay makes no test cases, if so.
  String? off;
  String? error;
  bool reading = false, showTakenOut = false;
  late final Timer timer;

  @override
  void initState() {
    super.initState();
    unawaited(read());
    timer = Timer.periodic(every, (_) => unawaited(read()));
  }

  @override
  void dispose() {
    timer.cancel();
    super.dispose();
  }

  Future<void> read({bool all = false}) async {
    if (reading) return;
    reading = true;
    try {
      final listed = await widget.api.testCases();
      // Relay adds up every comparison for this, so only where it is needed.
      final compared = all || comparisons == null || part == _Part.comparisons
          ? await widget.api.comparisons()
          : comparisons;
      if (!mounted) return;
      setState(() {
        off = listed.off;
        cases = listed.cases;
        comparisons = compared;
        error = null;
      });
    } catch (e) {
      if (mounted) setState(() => error = e.toString());
    } finally {
      reading = false;
    }
  }

  /// The test cases in one of these states, the newest first.
  List<Json> having(Set<String> states) => [
    for (final item in cases!)
      if (states.contains(item['status'])) item,
  ]..sort((a, b) => _at(b).compareTo(_at(a)));

  @override
  Widget build(BuildContext context) {
    final size = MediaQuery.sizeOf(context);
    final loaded = cases != null && comparisons != null;
    return Dialog(
      clipBehavior: Clip.antiAlias,
      child: SizedBox(
        width: 1040,
        height: size.height * .85,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(22, 14, 14, 10),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      'Test cases',
                      style: Theme.of(context).textTheme.titleLarge,
                    ),
                  ),
                  IconButton(
                    tooltip: 'Read again',
                    onPressed: () => read(all: true),
                    icon: const Icon(Icons.refresh),
                  ),
                  IconButton(
                    tooltip: 'Close',
                    onPressed: () => Navigator.pop(context),
                    icon: const Icon(Icons.close),
                  ),
                ],
              ),
            ),
            if (error != null)
              Padding(
                padding: const EdgeInsets.fromLTRB(22, 0, 22, 12),
                child: Notice(
                  Icons.cloud_off_outlined,
                  'Relay did not answer.',
                  loaded ? 'What you see may be out of date.' : error!,
                ),
              ),
            if (loaded) ...[
              Padding(
                padding: const EdgeInsets.fromLTRB(22, 0, 22, 10),
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: _parts(context),
                ),
              ),
              Expanded(
                // Not a lazy list: Tab reaches only what is built.
                child: SingleChildScrollView(
                  key: ValueKey(part),
                  padding: const EdgeInsets.fromLTRB(22, 0, 22, 18),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      if (off case final why?)
                        Notice(
                          Icons.warning_amber_rounded,
                          'This Relay makes no test cases.',
                          why,
                        ),
                      ...switch (part) {
                        _Part.review => _toReview(),
                        _Part.confirmed => _confirmed(),
                        _Part.comparisons => _comparisons(),
                      },
                    ],
                  ),
                ),
              ),
            ] else if (error == null)
              const LinearProgressIndicator(),
          ],
        ),
      ),
    );
  }

  static const waiting = {'candidate', 'deferred', 'preparing'};
  static const takenOut = {'dismissed', 'withdrawn'};

  Widget _parts(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    int count(_Part part) => switch (part) {
      _Part.review => having(waiting).length,
      _Part.confirmed => having(const {'confirmed'}).length,
      _Part.comparisons => comparisons!.length,
    };
    return SegmentedButton<_Part>(
      showSelectedIcon: false,
      style: SegmentedButton.styleFrom(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(9)),
        padding: const EdgeInsets.symmetric(horizontal: 14),
        backgroundColor: colors.surfaceContainerHighest,
        selectedBackgroundColor: colors.primaryContainer,
        selectedForegroundColor: colors.primary,
      ),
      segments: [
        for (final part in _Part.values)
          ButtonSegment(
            value: part,
            icon: Icon(part.icon, size: 16),
            label: Text('${part.label}  ${count(part)}'),
          ),
      ],
      selected: {part},
      onSelectionChanged: (chosen) {
        setState(() => part = chosen.single);
        unawaited(read());
      },
    );
  }

  List<Widget> _toReview() {
    final out = having(takenOut);
    final rows = [
      for (final status in const ['candidate', 'deferred', 'preparing'])
        for (final item in having({status})) _CaseRow(item),
    ];
    return [
      if (rows.isEmpty && off == null)
        const _Empty(
          Icons.inbox_outlined,
          'Nothing to review',
          'Press **This was wrong** under an answer. Relay then makes a private test of it by itself, and it appears here. It also makes one when you or the agent put a question in another project.',
        ),
      ...rows,
      if (out.isNotEmpty)
        ListTile(
          contentPadding: const EdgeInsets.symmetric(horizontal: 10),
          leading: Icon(showTakenOut ? Icons.expand_less : Icons.expand_more),
          title: Text(
            'Taken out (${out.length}): dismissed or withdrawn. No comparison uses them.',
            style: Theme.of(context).textTheme.bodySmall,
          ),
          onTap: () => setState(() => showTakenOut = !showTakenOut),
        ),
      if (showTakenOut) ...out.map(_CaseRow.new),
    ];
  }

  List<Widget> _confirmed() {
    final rows = having(const {'confirmed'});
    return [
      if (rows.isEmpty && off == null)
        const _Empty(
          Icons.check_circle_outline,
          'No confirmed tests',
          'A test comes here when you confirm it in **To review**. Every comparison then uses it.',
        ),
      ...rows.map(_CaseRow.new),
    ];
  }

  List<Widget> _comparisons() => [
    if (comparisons!.isEmpty && off == null)
      const _Empty(
        Icons.replay,
        'No comparisons',
        'A comparison tries two versions of memory on your confirmed tests. You start it with a command, and its result appears here.',
      ),
    ...comparisons!.map(_ComparisonRow.new),
    if (off == null) const _StartComparison(),
  ];
}

/// The report that a test case is listed by: the last that was not taken back.
Json? _reported(Json item) {
  final reports = (item['reports'] as List).cast<Json>();
  return reports.where((report) => report['withdrawnAt'] == null).lastOrNull ??
      reports.lastOrNull;
}

String _at(Json item) =>
    (_reported(item)?['at'] ?? item['createdAt']) as String;

class _CaseRow extends StatelessWidget {
  const _CaseRow(this.item);
  final Json item;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final status = item['status'], unavailable = item['unavailable'];
    final report = _reported(item);
    final by = report == null ? null : reportedBy(report);
    final more = (item['reports'] as List).length - 1;
    return _Row(
      icon: switch (unavailable) {
        'trash' => Icons.delete_outline,
        null when status == 'confirmed' => Icons.check_circle,
        null => by?.icon ?? Icons.help_outline,
        _ => Icons.link_off,
      },
      color: unavailable == null && status == 'confirmed' ? colors.right : null,
      title: Text(
        unavailable != null
            ? 'This test cannot be used now'
            : item['question'] as String? ??
                  'The question can no longer be shown',
        maxLines: 2,
        overflow: TextOverflow.ellipsis,
      ),
      detail: unavailable != null
          ? whyUnavailable(unavailable)
          : [
              by?.words ?? 'Made',
              shortTime(_at(item)),
              if (more > 0) plural(more, 'more report'),
            ].join(' · '),
      chips: [
        switch (status) {
          'candidate' => StateChip(
            Icons.new_releases_outlined,
            'New',
            color: colors.primary,
            fill: colors.primaryContainer,
          ),
          'deferred' => const StateChip(Icons.schedule, 'Decide later'),
          'preparing' => const StateChip(
            Icons.hourglass_empty,
            'Being prepared',
          ),
          'dismissed' => const StateChip(Icons.block, 'Dismissed'),
          'withdrawn' => const StateChip(Icons.undo, 'Withdrawn'),
          _ => null,
        },
        if (item['heldBack'] == true)
          const StateChip(Icons.visibility_off_outlined, 'Held back'),
      ].nonNulls.toList(),
    );
  }
}

class _ComparisonRow extends StatelessWidget {
  const _ComparisonRow(this.item);
  final Json item;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final sides = (item['sides'] as List).cast<Json>();
    final counted = item['counted'] as int, unjudged = item['unjudged'] as int;
    final waits = item['permission']?['state'] == 'waiting';
    return _Row(
      icon: item['kind'] == 'manager' ? Icons.replay : Icons.search,
      title: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        spacing: 4,
        children: [
          for (final (index, name) in versionNames(sides).indexed)
            VersionLabel(index, name, sides[index]['name'] as String),
        ],
      ),
      detail: [
        shortTime(item['at'] as String),
        item['kind'] == 'manager' ? 'Tests saving' : 'Tests finding',
        plural(item['cases'] as int, 'test case'),
        if (counted > 0)
          for (final (index, side) in sides.indexed)
            '${versionLetter(index)}: ${side['right']} of ${counted * (side['times'] as int)} right',
      ].join(' · '),
      chips: [
        if (waits)
          StateChip(
            Icons.lock_outline,
            'Waits for your permission',
            color: colors.late,
            fill: colors.lateFill,
          )
        else if (item['status'] == 'running')
          const StateChip(Icons.hourglass_empty, 'Running')
        else if (item['status'] == 'stopped')
          const StateChip(Icons.stop_circle_outlined, 'Stopped'),
        if (unjudged > 0)
          StateChip(
            Icons.help_outline,
            '$unjudged to judge',
            color: colors.primary,
            fill: colors.primaryContainer,
          ),
      ],
    );
  }
}

/// One line of a list: what it is by its icon, then its state.
class _Row extends StatelessWidget {
  const _Row({
    required this.icon,
    this.color,
    required this.title,
    required this.detail,
    required this.chips,
  });
  final IconData icon;
  final Color? color;
  final Widget title;
  final String detail;
  final List<Widget> chips;

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 11),
    decoration: BoxDecoration(
      border: Border(
        bottom: BorderSide(color: Theme.of(context).colorScheme.outline),
      ),
    ),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 12,
      children: [
        Icon(icon, size: 20, color: color),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            spacing: 2,
            children: [
              DefaultTextStyle.merge(
                style: Theme.of(context).textTheme.titleMedium!
                    .copyWith(fontWeight: FontWeight.w500),
                child: title,
              ),
              Text(detail, style: Theme.of(context).textTheme.bodySmall),
            ],
          ),
        ),
        if (chips.isNotEmpty)
          Column(
            crossAxisAlignment: CrossAxisAlignment.end,
            spacing: 4,
            children: chips,
          ),
      ],
    ),
  );
}

/// What a part says while it is empty. A word between `**` is bold.
class _Empty extends StatelessWidget {
  const _Empty(this.icon, this.title, this.text);
  final IconData icon;
  final String title, text;

  @override
  Widget build(BuildContext context) => Center(
    child: ConstrainedBox(
      constraints: const BoxConstraints(maxWidth: 470),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 30),
        child: Column(
          spacing: 10,
          children: [
            Icon(icon, size: 34, color: Theme.of(context).colorScheme.primary),
            Text(title, style: Theme.of(context).textTheme.titleMedium),
            Text.rich(
              TextSpan(
                children: [
                  for (final (index, words) in text.split('**').indexed)
                    TextSpan(
                      text: words,
                      style: index.isOdd
                          ? const TextStyle(fontWeight: FontWeight.w600)
                          : null,
                    ),
                ],
              ),
              textAlign: TextAlign.center,
            ),
          ],
        ),
      ),
    ),
  );
}

/// The commands that start a comparison. No button does.
class _StartComparison extends StatelessWidget {
  const _StartComparison();
  static const _command = 'node --import tsx tools/memory-eval.ts --private';

  @override
  Widget build(BuildContext context) {
    final small = Theme.of(context).textTheme.bodySmall;
    Widget way(String title, String text, String sides) => Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 4,
      children: [
        Text(title, style: Theme.of(context).textTheme.titleSmall),
        Text(text, style: small),
        CommandToCopy('$_command $sides'),
      ],
    );
    return Padding(
      padding: const EdgeInsets.only(top: 20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 14,
        children: [
          Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            spacing: 4,
            children: [
              Text(
                'Start a comparison',
                style: Theme.of(context).textTheme.titleMedium,
              ),
              Text(
                'Run one of these commands in the Relay folder on the computer that runs Relay. In place of FOLDER, write the folder of the other version.',
                style: small,
              ),
            ],
          ),
          way(
            'Does it find the right value?',
            'Each version looks up again what the answer had looked up. No model runs, and it costs nothing.',
            'retrieval @. @FOLDER',
          ),
          way(
            'Does it save the right value in time?',
            'Each version gets your messages again, and what the model did then is played back. No model runs, and it costs nothing.',
            'manager recorded@. recorded@FOLDER',
          ),
          way(
            'Does it save and answer better with a real model?',
            'This costs money and sends private text to the company of the model. The command waits until you allow it, with a limit.',
            'manager deepseek-flash@. deepseek-flash@FOLDER',
          ),
        ],
      ),
    );
  }
}
