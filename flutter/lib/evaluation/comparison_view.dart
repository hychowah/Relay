// Desktop only. One comparison of versions of memory: what a person must judge
// first, then what differs, the totals, each test case and what is left out.
import 'dart:async';
import 'dart:convert';

import 'package:material_ui/material_ui.dart';

import '../relay_api.dart';
import 'compared.dart';
import 'comparison_cases.dart';
import 'comparison_judging.dart';
import 'comparison_permission.dart';
import 'comparison_totals.dart';
import 'comparison_words.dart';
import 'just_came.dart';
import 'kept_fresh.dart';
import 'test_case_parts.dart';
import 'version_names.dart';

// What is true only while the comparison waits.
const _changed = (
  'What would be sent has changed,',
  'so nothing is allowed. Read it again, and type a limit again.',
);
const _notAllowed = 'It is not allowed so far.';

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

  /// Hears the result to judge once it can be read.
  final _justCame = JustCame();

  /// The limit of the press that allows when Relay did not answer it, so that
  /// Relay must first say whether that counted.
  double? unsure;

  /// Relay did not answer the last press on Stop. This stands apart from
  /// [notice], since it holds as long as there is something to stop.
  bool stopLost = false;

  String? done;
  (String, String)? notice;

  @override
  void dispose() {
    _justCame.dispose();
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
      if (seen case final before?
          when before.waits &&
              next.waits &&
              jsonEncode(before.permission) != jsonEncode(next.permission)) {
        notice = _changed;
      }
      take(next);
      if (unsure case final usd?) {
        unsure = null;
        notice = next.waits
            ? (
                _notAllowed,
                'Relay still waits for your permission. Your last press, with the limit of ${dollars(usd)}, can still arrive. If it arrives before your next one, that limit holds.',
              )
            : null;
      }
      if (!next.waits && (notice == _changed || notice?.$1 == _notAllowed)) {
        notice = null;
      }
    };
  }

  void take(Compared next) {
    seen = next;
    final one = _toJudge(next);
    _justCame.shows(one != null && _found(one) != null ? one : null);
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
    if (one == null || !_justCame.counts) return;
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

  /// Only what is shown can be allowed. It is read once more first, since it
  /// may have changed in the seconds since.
  void allow(Compared shown, double maxUsd) {
    final dialog = ModalRoute.of(context);
    if (!shown.waits || unsure != null || error != null) return;
    var asked = false;
    unawaited(
      send(
        () async {
          final now = Compared(await widget.api.comparison(widget.id));
          if (!mounted ||
              dialog?.isActive == false ||
              jsonEncode(now.permission) != jsonEncode(shown.permission)) {
            return now;
          }
          asked = true;
          return Compared(
            await widget.api.allowComparison(
              widget.id,
              provider:
                  shown.sides.map((side) => side['provider']).nonNulls.first
                      as String,
              cases: shown.permission!['cases'] as int,
              maxUsd: maxUsd,
            ),
          );
        },
        (now) {
          take(now);
          notice = asked
              ? null
              : now.waits
              ? _changed
              : (
                  'This press allowed nothing.',
                  'This comparison has changed since. This is how it is now.',
                );
        },
        refused: (error) {
          unsure = asked && !isRefusal(error) ? maxUsd : null;
          notice = unsure != null
              ? (
                  'Relay did not answer.',
                  'It is not known yet whether it is allowed. Relay is asked again.',
                )
              : (
                  'This press allowed nothing.',
                  isRefusal(error) ? '$error' : 'Relay did not answer.',
                );
        },
      ),
    );
  }

  /// Ends a comparison that the user allowed. It can also have ended by itself
  /// a moment ago, so only Relay's answer says what came of the press.
  void stop() => unawaited(
    send(
      () => widget.api.endComparison(widget.id),
      (data) {
        final now = Compared(data);
        notice = null;
        stopLost = false;
        take(now);
        done = now.data['status'] == 'stopped'
            ? 'It is stopped, and sends nothing more. What was already sent can still cost something, within the limit.'
            : 'There was nothing left to stop. It had already finished.';
        unawaited(read());
      },
      refused: (error) {
        stopLost = !isRefusal(error);
        notice = stopLost ? null : ('Not stopped.', '$error');
      },
    ),
  );

  void scoreAgain() => unawaited(
    send(
      () => widget.api.scoreAgain(widget.id),
      (data) {
        notice = null;
        take(Compared(data));
        done = 'Scored again with the checks and the rules as they are now.';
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
    final canStop = seen != null && seen.running && seen.sends;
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
            // Also while results wait to be judged.
            if (canStop)
              Tooltip(
                message: 'Ends this comparison, so that nothing more is sent.',
                child: OutlinedButton.icon(
                  onPressed: busy ? null : stop,
                  icon: const Icon(Icons.stop_circle_outlined, size: 16),
                  label: const Text('Stop'),
                ),
              ),
            if (tried && seen.outdated == 0)
              Tooltip(
                message: 'Scores the same results with the checks and the rules as they are now. No model runs.',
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
          if (stopLost && canStop)
            const Notice(
              Icons.sync_problem,
              'Relay did not answer Stop.',
              'It may still run. While you see Stop above, press it again.',
            ),
          if (notice case (final strong, final text))
            Notice(Icons.sync_problem, strong, text),
          if (seen != null && seen.outdated > 0)
            Notice(
              Icons.update,
              '${plural(seen.outdated, 'check')} ${seen.outdated == 1 ? 'has' : 'have'} no result that still holds.',
              'What was asked or expected has changed since, or how Relay scores. Score again or, where the question has changed, start a new comparison.',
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
        if (seen.waits)
          AskPermission(
            // Something else to allow needs a limit of its own, so that the
            // second press of two does not allow it.
            key: ValueKey(jsonEncode(seen.permission)),
            seen,
            known: error == null && unsure == null,
            busy: busy,
            onAllow: (usd) => allow(seen, usd),
          )
        else ...[
          if (seen.permission != null) PermissionLine(seen),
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
                      () => open = open == item['id']
                          ? null
                          : item['id'] as String,
                    );
                    if (open != null) unawaited(read());
                  },
                  onJudge: judge,
                ),
            ],
          ),
        ],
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
