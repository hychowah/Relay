// Desktop only. Workspace menu → Test cases: the private tests that Relay made
// of wrong answers, and the comparisons of versions of memory on them. All of
// it is private, so no request of it goes into a bug recording.
import 'dart:async';

import 'package:material_ui/material_ui.dart';

import '../relay_api.dart';
import 'case_review.dart';
import 'case_words.dart';
import 'comparison_view.dart';
import 'kept_fresh.dart';
import 'test_case_parts.dart';
import 'version_names.dart';

enum _Part {
  review('To review', Icons.inbox_outlined),
  confirmed('Confirmed', Icons.check_circle_outline),
  comparisons('Comparisons', Icons.compare_arrows);

  const _Part(this.label, this.icon);
  final String label;
  final IconData icon;
}

/// The window with its three parts. It reads them again every few seconds or,
/// while a test case or a comparison is open, only that one, so that a Forget or Trash
/// elsewhere takes the text away here.
class TestCasesDialog extends StatefulWidget {
  const TestCasesDialog({super.key, required this.api, required this.onChat});
  final RelayApi api;

  /// Opens a chat behind the window, which then closes.
  final Future<void> Function(String id) onChat;
  @override
  State<TestCasesDialog> createState() => _TestCasesDialogState();
}

class _TestCasesDialogState extends State<TestCasesDialog> with KeptFresh {
  _Part part = _Part.review;
  List<Json>? cases, comparisons;

  /// Why this Relay makes no test cases, if so.
  String? off;
  bool showTakenOut = false, readAll = false;

  /// The test case or the comparison that is open, and the row that was opened
  /// last, where the keyboard goes on after the way back.
  String? openCase, openComparison, last;

  /// What was done to the test case that was open before.
  String? done;

  @override
  bool get covered => openCase != null || openComparison != null;

  @override
  Future<VoidCallback> load() async {
    // Relay adds up every comparison for this, so only where it is needed.
    final needed = readAll || comparisons == null || part == _Part.comparisons;
    readAll = false;
    final listed = await widget.api.testCases();
    final compared = needed ? await widget.api.comparisons() : null;
    return () {
      off = listed.off;
      cases = listed.cases;
      comparisons = compared ?? comparisons;
    };
  }

  void showCase(String? id) => show(() => openCase = id, id);
  void showComparison(String? id) => show(() => openComparison = id, id);

  /// Opens [id] or, when it is null, the list. What the list showed is not
  /// kept behind it, since its questions can be forgotten meanwhile.
  void show(VoidCallback opens, String? id) {
    setState(() {
      opens();
      last = id ?? last;
      done = null;
      cases = null;
      dropRead();
    });
    unawaited(read());
  }

  /// Leaves a test case that is decided or deleted, for the [next] new one if
  /// there is one.
  Future<void> goOn(String said, {required bool next}) async {
    final before = openCase;
    setState(() {
      openCase = null;
      done = said;
    });
    await read();
    if (!mounted || !next || covered || cases == null) return;
    final item = having(const {'candidate'})
        .where((item) => item['id'] != before && item['unavailable'] == null)
        .firstOrNull;
    if (item != null) {
      showCase(item['id'] as String);
      setState(() => done = said);
    }
  }

  /// The test cases in one of these states, the newest first.
  List<Json> having(Set<String> states) => [
    for (final item in cases!)
      if (states.contains(item['status'])) item,
  ]..sort((a, b) => _at(b).compareTo(_at(a)));

  @override
  Widget build(BuildContext context) => Dialog(
    clipBehavior: Clip.antiAlias,
    child: SizedBox(
      width: 1040,
      height: MediaQuery.sizeOf(context).height * .85,
      child: switch (openCase) {
        final id? => CaseReview(
          key: ValueKey(id),
          api: widget.api,
          id: id,
          done: done,
          onBack: () => showCase(null),
          onOpen: showCase,
          onDone: goOn,
          onChat: widget.onChat,
        ),
        null => switch (openComparison) {
          final id? => ComparisonView(
            key: ValueKey(id),
            api: widget.api,
            id: id,
            onBack: () => showComparison(null),
          ),
          null => _list(context),
        },
      },
    ),
  );

  Widget _list(BuildContext context) {
    final loaded = cases != null && comparisons != null;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ScreenHead(
          'Test cases',
          // Not before the row that was opened last can be there.
          focused: !_showsLast && (loaded || error != null || last == null),
          actions: [
            IconButton(
              tooltip: 'Read again',
              onPressed: () {
                readAll = true;
                unawaited(read());
              },
              icon: const Icon(Icons.refresh),
            ),
          ],
        ),
        if (staleNotice(shown: loaded) case final notice?)
          Padding(
            padding: const EdgeInsets.fromLTRB(22, 0, 22, 12),
            child: notice,
          ),
        if (done case final done?) DoneLine(done),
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
              // So that Page Down works wherever the keyboard is.
              primary: true,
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

  /// Whether the row that was opened last is there to have the keyboard.
  bool get _showsLast => switch (part) {
    _Part.comparisons => (comparisons ?? const <Json>[]).any(_wasLast),
    _Part.confirmed =>
      cases != null && having(const {'confirmed'}).any(_wasLast),
    _Part.review =>
      cases != null &&
          having({...waiting, if (showTakenOut) ...takenOut}).any(_wasLast),
  };
  bool _wasLast(Json item) => item['id'] == last;

  Widget row(Json item) => _CaseRow(
    item,
    autofocus: _wasLast(item),
    onTap: () => showCase(item['id'] as String),
  );

  List<Widget> _toReview() {
    final out = having(takenOut);
    final rows = [
      for (final status in const ['candidate', 'deferred', 'preparing'])
        for (final item in having({status})) row(item),
    ];
    return [
      if (rows.isEmpty && off == null)
        const EmptyPart(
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
      if (showTakenOut) ...out.map(row),
    ];
  }

  List<Widget> _confirmed() {
    final rows = having(const {'confirmed'});
    return [
      if (rows.isEmpty && off == null)
        const EmptyPart(
          Icons.check_circle_outline,
          'No confirmed tests',
          'A test comes here when you confirm it in **To review**. Comparisons then use it, unless you hold it back.',
        ),
      ...rows.map(row),
    ];
  }

  List<Widget> _comparisons() => [
    if (comparisons!.isEmpty && off == null)
      const EmptyPart(
        Icons.compare_arrows,
        'No comparisons',
        'A comparison tries two versions of memory on your confirmed tests. You start it with a command, and its result appears here.',
      ),
    for (final item in comparisons!)
      _ComparisonRow(
        item,
        autofocus: _wasLast(item),
        onTap: () => showComparison(item['id'] as String),
      ),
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
  const _CaseRow(this.item, {required this.onTap, required this.autofocus});
  final Json item;
  final VoidCallback onTap;
  final bool autofocus;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final status = item['status'], unavailable = item['unavailable'];
    final report = _reported(item);
    final by = report == null ? null : reportedBy(report);
    final more = (item['reports'] as List).length - 1;
    return _Row(
      onTap: onTap,
      autofocus: autofocus,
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
        if (status != 'confirmed') caseChip(status as String, colors),
        if (item['heldBack'] == true)
          const StateChip(Icons.visibility_off_outlined, 'Held back'),
      ],
    );
  }
}

class _ComparisonRow extends StatelessWidget {
  const _ComparisonRow(
    this.item, {
    required this.onTap,
    required this.autofocus,
  });
  final Json item;
  final VoidCallback onTap;
  final bool autofocus;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final sides = (item['sides'] as List).cast<Json>();
    final counted = item['counted'] as int, unjudged = item['unjudged'] as int;
    return _Row(
      onTap: onTap,
      autofocus: autofocus,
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
        // With one still to judge they could tell which version it is from.
        if (counted > 0 && unjudged == 0)
          for (final (index, side) in sides.indexed)
            side['times'] == 1
                ? '${versionLetter(index)}: ${side['right']} of $counted checks right'
                : '${versionLetter(index)}: right ${side['right']} of ${counted * (side['times'] as int)} times',
      ].join(' · '),
      chips: [
        ?comparisonChip(item, colors),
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
    required this.onTap,
    required this.autofocus,
  });
  final IconData icon;
  final Color? color;
  final Widget title;
  final String detail;
  final List<Widget> chips;
  final VoidCallback onTap;
  final bool autofocus;

  @override
  Widget build(BuildContext context) => InkWell(
    onTap: onTap,
    autofocus: autofocus,
    child: Ink(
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
          const Icon(Icons.chevron_right),
        ],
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
            'This costs money and sends private text to the company of the model. The command waits until you allow it here, with a limit.',
            'manager deepseek-flash@. deepseek-flash@FOLDER',
          ),
        ],
      ),
    );
  }
}
