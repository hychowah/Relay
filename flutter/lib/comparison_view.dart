// Desktop only. One comparison of versions of memory: what a person must judge
// first, then what differs, the totals, each test case and what is left out.
import 'dart:async';
import 'dart:convert';

import 'package:material_ui/material_ui.dart';

import 'comparison_cases.dart';
import 'comparison_judging.dart';
import 'comparison_totals.dart';
import 'comparison_words.dart';
import 'relay_api.dart';
import 'test_case_parts.dart';
import 'version_names.dart';

class ComparisonView extends StatefulWidget {
  const ComparisonView({
    super.key,
    required this.api,
    required this.id,
    required this.onBack,
  });
  final RelayApi api;
  final String id;
  final VoidCallback onBack;
  @override
  State<ComparisonView> createState() => _ComparisonViewState();
}

class _ComparisonViewState extends State<ComparisonView> with KeptFresh {
  Compared? seen;

  /// The comparison itself is gone.
  bool gone = false;

  /// The names of the projects and the questions of the test cases by their
  /// ids, as they were for the test cases in [_namedFor].
  Map<String, String> projects = {}, titles = {};
  String? _namedFor;

  /// What the tries that are shown found, by their ids.
  Map<String, List<Json>> found = {};

  /// The test case that is unfolded.
  String? open;

  /// The result that the user judges now, how many are judged, and whether the
  /// user wants to see the results before the last.
  ToJudge? judging;
  int judged = 0;
  bool shown = false;

  /// The result to judge that can be read. While [_justCame] runs it came a
  /// moment ago, so that a press was still meant for the one before.
  ToJudge? _readable;
  Timer? _justCame;

  String? done;
  (String, String)? notice;

  @override
  void dispose() {
    _justCame?.cancel();
    super.dispose();
  }

  /// The one to judge in [next]: the same as before while it waits.
  ToJudge? _toJudge(Compared next) => shown || next.pending.isEmpty
      ? null
      : next.pending.contains(judging)
      ? judging
      : next.pending.first;

  @override
  Future<VoidCallback> load() async {
    final Compared next;
    try {
      next = Compared(await widget.api.comparison(widget.id));
    } on RelayApiException catch (e) {
      if (e.status != 404) rethrow;
      return () {
        gone = true;
        seen = judging = notice = done = null;
      };
    }
    // The questions are in the list of test cases, which is read again only
    // when something about these test cases has changed.
    final naming = jsonEncode([
      next.data['removed'],
      for (final item in next.cases) [item['id'], item['unavailable']],
    ]);
    final named = naming == _namedFor
        ? null
        : (
            await widget.api.projects(private: true),
            await widget.api.testCases(),
          );
    final one = _toJudge(next);
    final texts = <String, List<Json>>{};
    await Future.wait([
      for (final id in {
        ?one?.attempt,
        if (one == null)
          for (final item in next.cases)
            if (item['id'] == open && item['unavailable'] == null)
              for (final tried in Compared.tries(item))
                if (tried['status'] == 'done') tried['attempt'] as String,
      })
        widget.api
            .foundIn(id)
            // It is gone since the comparison was read, a moment ago.
            .catchError((_) => <Json>[], test: isRefusal)
            .then((list) => texts[id] = list),
    ]);
    return () {
      if (named case (final all, final listed)?) {
        _namedFor = naming;
        projects = {for (final project in all) project.id: project.name};
        titles = {
          for (final item in listed.cases)
            if (item['question'] case final String text)
              item['id'] as String: text,
        };
      }
      found = texts;
      take(next);
    };
  }

  void take(Compared next) {
    seen = next;
    final one = _toJudge(next);
    final readable = one != null && _found(one) != null ? one : null;
    if (readable != _readable) {
      _readable = readable;
      _justCame?.cancel();
      _justCame = Timer(const Duration(milliseconds: 400), () {});
    }
    if (one == judging) return;
    if (one == null && !shown && judged > 0) {
      done = 'That was the last one. These are the results.';
    }
    judging = one;
    notice = null;
  }

  Json? _found(ToJudge one) =>
      found[one.attempt]?.where((item) => item['id'] == one.check).firstOrNull;

  /// A press on the card, which counts only for a result that is there to read.
  void judgeNext(String verdict) {
    final one = judging;
    if (one == null || one != _readable || _justCame!.isActive) return;
    judge(one, verdict, () => judged++);
  }

  void judge(ToJudge result, String verdict, [VoidCallback? then]) {
    unawaited(
      send(
        () => widget.api.judge(result.attempt, result.check, verdict),
        (data) {
          notice = done = null;
          then?.call();
          take(Compared(data));
          unawaited(read());
        },
        refused: (error) => notice = isRefusal(error)
            ? ('Not saved.', '$error')
            : (
                'Relay did not answer.',
                'If your last press did not count, press again.',
              ),
      ),
    );
  }

  void scoreAgain() => unawaited(
    send(
      () => widget.api.scoreAgain(widget.id),
      (data) {
        notice = null;
        take(Compared(data));
        done = 'Scored again with the checks as they are now.';
        unawaited(read());
      },
      refused: (error) => notice = isRefusal(error)
          ? ('Not scored again.', '$error')
          : ('Relay did not answer.', 'It may not have scored them again.'),
    ),
  );

  @override
  Widget build(BuildContext context) {
    final seen = this.seen, one = judging;
    final tried =
        seen != null &&
        seen.cases.any(
          (item) =>
              Compared.tries(item).any((tried) => tried['status'] == 'done'),
        );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ScreenHead(
          'Comparison',
          onBack: widget.onBack,
          actions: [
            if (seen != null)
              ?comparisonChip(seen.data, Theme.of(context).colorScheme),
            if (tried && seen.outdated == 0)
              Tooltip(
                message: 'Scores the same results with the checks as they are now. No model runs.',
                child: TextButton.icon(
                  onPressed: scoreAgain,
                  icon: const Icon(Icons.calculate_outlined, size: 16),
                  label: const Text('Score again'),
                ),
              ),
          ],
        ),
        if (busy) const LinearProgressIndicator(),
        if (done case final done?) DoneLine(done),
        for (final line in [
          staleNotice(shown: seen != null),
          if (notice case (final strong, final text))
            Notice(Icons.sync_problem, strong, text),
          if (seen != null && seen.outdated > 0)
            Notice(
              Icons.update,
              '${plural(seen.outdated, 'check')} ${seen.outdated == 1 ? 'has' : 'have'} no result that still holds.',
              'What was asked or expected has changed since. Score again or, where the question has changed, start a new comparison.',
              action: FilledButton(
                onPressed: scoreAgain,
                child: const Text('Score again'),
              ),
            ),
        ])
          if (line != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(22, 0, 22, 10),
              child: line,
            ),
        if (gone)
          const Padding(
            padding: EdgeInsets.symmetric(horizontal: 22),
            child: EmptyPart(
              Icons.link_off,
              'This comparison is gone',
              'Its test cases were deleted, or something that it used was forgotten.',
            ),
          )
        else if (seen == null)
          if (error == null)
            const LinearProgressIndicator()
          else
            const SizedBox()
        else if (one != null)
          Expanded(
            child: Judging(
              result: one,
              item: _found(one),
              projects: projects,
              hidesReply: seen.mixed,
              place: '${judged + 1} of ${judged + seen.pending.length}',
              onJudge: judgeNext,
              onShow: () {
                setState(() {
                  shown = true;
                  take(seen);
                });
                unawaited(read());
              },
            ),
          )
        else
          Expanded(
            child: SingleChildScrollView(
              // So that Page Down works wherever the keyboard is.
              primary: true,
              padding: const EdgeInsets.fromLTRB(22, 0, 22, 18),
              child: _results(context, seen),
            ),
          ),
      ],
    );
  }

  Widget _results(BuildContext context, Compared seen) {
    final theme = Theme.of(context), small = theme.textTheme.bodySmall;
    final cases = [
      for (final different in const [true, false])
        ...seen.cases.where((item) => seen.isDifferent(item) == different),
    ];
    final pending = seen.pending.length;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 14,
      children: [
        Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: 6,
          children: [
            for (final (index, name) in seen.names.indexed)
              VersionLabel(index, name, seen.sides[index]['name'] as String),
            Text(
              [
                shortTime(seen.data['at'] as String),
                seen.saysAgain
                    ? 'Your messages were said again to each version, to test what it saves.'
                    : 'Each version looked up again what the answer had looked up.',
              ].join(' · '),
              style: small,
            ),
          ],
        ),
        if (seen.permission?['state'] == 'waiting')
          const Notice(
            Icons.lock_outline,
            'This comparison waits for your permission.',
            'Nothing has left this computer yet.',
          ),
        if (pending > 0)
          Notice(
            Icons.help_outline,
            '$pending to judge.',
            'Relay cannot tell by itself whether ${pending == 1 ? 'this result is' : 'these results are'} right.',
            action: OutlinedButton(
              onPressed: () {
                setState(() {
                  shown = false;
                  open = null;
                  take(seen);
                });
                unawaited(read());
              },
              child: const Text('Judge'),
            ),
          ),
        whatDiffers(seen),
        ComparisonTotals(seen),
        Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: 8,
          children: [
            Text('Each test case', style: theme.textTheme.titleMedium),
            if (cases.isEmpty)
              Text(
                seen.data['removed'] as int > 0
                    ? 'Nothing of its test cases is left.'
                    : 'No confirmed test case could be tried.',
              ),
            for (final item in cases)
              ComparedCase(
                key: ValueKey(item['id']),
                seen: seen,
                item: item,
                title: titles[item['id']],
                found: found,
                projects: projects,
                open: open == item['id'],
                onToggle: () {
                  setState(
                    () =>
                        open = open == item['id'] ? null : item['id'] as String,
                  );
                  if (open != null) unawaited(read());
                },
                onJudge: judge,
              ),
          ],
        ),
        LeftOut(seen),
        Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: 6,
          children: [
            Text(
              'The same as text, without anything private, in the Relay folder on the computer that runs Relay:',
              style: small,
            ),
            CommandToCopy(
              'node --import tsx tools/memory-eval.ts --open ${seen.id}',
            ),
          ],
        ),
      ],
    );
  }
}
