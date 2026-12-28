// Desktop only. A comparison of versions of memory as Relay gives it, and the
// words for its results. A word that is not known here gets a general sentence.
import 'package:material_ui/material_ui.dart';

import 'relay_api.dart';
import 'test_case_parts.dart';
import 'version_names.dart';

/// One result of one try, which a person can judge.
typedef ToJudge = ({String attempt, String check});

class Compared {
  Compared(this.data);
  final Json data;

  String get id => data['id'] as String;
  late final sides = (data['sides'] as List).cast<Json>();
  late final names = versionNames(sides);
  late final cases = (data['cases'] as List).cast<Json>();
  Json? get permission => data['permission'];
  bool get waits => permission?['state'] == 'waiting';
  bool get running => data['status'] == 'running';

  /// Whether the user allowed it to send, and it still may.
  bool get sends => permission?['state'] == 'given';

  /// Whether messages were said again, and not only looked up again.
  bool get saysAgain => data['kind'] == 'manager';
  int get outdated => data['outdated'] as int;

  /// Whether the original calls stand beside a model that answers.
  late final mixed =
      {for (final side in sides) side['model'] == 'recorded'}.length > 1;

  /// How many tries a test case has when none is gone.
  late final _tries = sides.fold(
    0,
    (sum, side) => sum + (side['times'] as int),
  );

  static List<Json> tries(Json item) => (item['sides'] as List).cast<Json>();
  static List<Json> checks(Json tried) =>
      (tried['checks'] as List).cast<Json>();

  /// Whether every version tried it to the end. Only then does it count.
  bool isWhole(Json item) =>
      item['unavailable'] == null &&
      tries(item).length == _tries &&
      tries(item).every((tried) => tried['status'] == 'done');

  /// Whether some version still tries it, or will.
  bool isUnderWay(Json item) =>
      running &&
      tries(
        item,
      ).any((tried) => const {'waiting', 'running'}.contains(tried['status']));

  /// The checks that count, by their ids.
  Set<String> counted(Json item) => {
    if (isWhole(item))
      for (final check in checks(tries(item).first))
        if (tries(item).every(
          (tried) => checks(tried).any(
            (one) => one['id'] == check['id'] && one['result'] != 'not tested',
          ),
        ))
          check['id'] as String,
  };

  /// What waits for a person's word: the results that Relay counts as such.
  /// Those of one question stand together, by the ids of their tries, which are
  /// random and so do not tell the version.
  late final List<ToJudge> pending = [
    for (final item in cases)
      for (final id in counted(item))
        ...[
          for (final tried in tries(item))
            if (checks(tried).any(
              (check) => check['id'] == id && check['result'] == 'to review',
            ))
              (attempt: tried['attempt'] as String, check: id),
        ]..sort((a, b) => a.attempt.compareTo(b.attempt)),
  ];

  /// The results of one check by one version, one for each time it tried.
  List<Object?> results(Json item, int side, String check) => [
    for (final tried in tries(item))
      if (tried['side'] == side && tried['status'] == 'done')
        checks(tried).where((one) => one['id'] == check).firstOrNull?['result'],
  ];

  /// How long one version took for all its tries, in milliseconds.
  int took(int side) => [
    for (final item in cases)
      for (final tried in tries(item))
        if (tried['side'] == side) tried['ms'] as int? ?? 0,
  ].fold(0, (sum, ms) => sum + ms);

  /// Whether the versions did not do the same on it.
  bool isDifferent(Json item) => counted(item).any(
    (check) =>
        {
          for (final (side, _) in sides.indexed)
            _shares(results(item, side, check)),
        }.length >
        1,
  );

  /// Each result with how much of the times it came, as text.
  static String _shares(List<Object?> results) => ([
    for (final one in {...results})
      '$one ${results.where((result) => result == one).length / results.length}',
  ]..sort()).join(', ');
}

/// The results in the order to show them in.
const resultOrder = [
  ...['right', 'wrong', 'not ready', 'out of reach', 'to review'],
  'not tested',
];

/// The look and the word of a result.
({IconData icon, Color? color, String word}) resultLook(
  Object? result,
  ColorScheme colors,
) => switch (result) {
  'right' => (icon: Icons.check_circle, color: colors.right, word: 'right'),
  'wrong' => (icon: Icons.cancel, color: colors.error, word: 'wrong'),
  'not ready' => (
    icon: Icons.schedule,
    color: colors.late,
    word: 'not there yet',
  ),
  'out of reach' => (
    icon: Icons.wrong_location_outlined,
    color: colors.late,
    word: 'out of reach',
  ),
  'to review' => (
    icon: Icons.help_outline,
    color: colors.primary,
    word: 'to be judged',
  ),
  'not tested' => (icon: Icons.remove, color: null, word: 'not tested'),
  _ => (
    icon: Icons.question_mark,
    color: null,
    word: 'a result that this app does not know',
  ),
};

/// How a try that has no results ended, or that it did not.
String tryState(Object? status) => switch (status) {
  'waiting' => 'not tried yet',
  'running' => 'being tried now',
  'failed' => 'did not finish: this version failed on it',
  'ended' => 'stopped early',
  _ => 'in a state that this app does not know',
};

/// Why a test case of a comparison shows no results.
String whyNoResults(Object? reason) => switch (reason) {
  'incomplete' => 'It lacks something now that it needs.',
  'disputed' => 'It is not confirmed any more.',
  'excluded' => 'It was dismissed or withdrawn.',
  _ => whyUnavailable(reason),
};

String inSeconds(Object ms) => '${((ms as num) / 1000).toStringAsFixed(1)} s';

/// The time and the cost of one try, and what is not known of it.
List<String> tryTimes(Json tried) {
  final Json? timing = tried['timing'];
  final unknown = [...?(timing?['unknown'] as List?)];
  return [
    if (timing != null) ...[
      if (timing['usableMs'] case final Object ms)
        'The value could be used after ${inSeconds(ms)}.'
      else if (!unknown.contains('usable'))
        'The value could not be used.',
      if (timing['neededMs'] case final Object ms)
        'It was needed after ${inSeconds(ms)}.',
      'Reply time: ${inSeconds(timing['replyMs'] as Object)}.',
    ],
    if (tried['usd'] case final num usd) 'Cost: \$${usd.toStringAsFixed(4)}.',
    if (timing != null) ...[
      if ((timing['lateMs'] as num) > 0)
        'A message came ${inSeconds(timing['lateMs'] as Object)} later than in the original, because the reply before it was not over.',
      if ((timing['alsoSaved'] as int) > 0)
        'It also saved ${plural(timing['alsoSaved'] as int, 'other value')} from that message.',
      if (unknown.isNotEmpty)
        'Not known: ${{for (final word in unknown) notKnown(word)}.join('; ')}.',
    ],
  ];
}

/// What nobody can tell of a try.
String notKnown(Object? word) => switch (word) {
  'usable' => 'whether it saved the value, which you must judge',
  'needed' => 'when it read memory',
  'reply' => 'what it would reply, since no reply came',
  'answer' => 'what a model would answer, since none did',
  'chats' => 'whether the answer came from memory, since the model searched the chats too',
  'tools' => 'what a tool would have given that a test does not have',
  'check' => 'what the model would have said in its check after a reply, which the recording does not tell',
  'refused' => 'what the model would have done next, since this version refused a call that Relay did not refuse then',
  'elsewhere' => 'what came of a change to memory in between, from another chat, an earlier message or by hand, which no version got here',
  _ => 'something that this app has no words for',
};

String _part(Object? word) => switch (word) {
  'routing' => 'which project a question starts in',
  'extraction' => 'what it takes from your words',
  'schedule' => 'when memory checks a reply',
  'updates' => 'which value stands',
  'search' => 'what a search finds',
  'ranking' => 'the order of what it finds',
  'context' => 'what fits into the answer’s room',
  'model' => 'the model that answers',
  'rest' => 'memory’s other code',
  'contract' => 'how Relay and memory work together',
  _ => 'a part that this app has no words for',
};

/// Whether anyone can tell what helped. [Notice.good] when so.
Notice whatDiffers(Compared seen) {
  final differs = (seen.data['differs'] as List).cast<String>();
  final parts = differs.map((word) => '${_part(word)} ($word)').join('; ');
  final cause = seen.data['cause'] != null,
      chance = seen.data['chance'] == true;
  final one = differs.length == 1;
  if (seen.sides.length == 1) {
    return const Notice(
      Icons.looks_one_outlined,
      'Only one version was tried,',
      'so there is nothing to compare it with.',
    );
  }
  if (differs.isEmpty) {
    return const Notice(
      Icons.drag_handle,
      'These are the same version of memory,',
      'so nothing here shows that one is better.',
    );
  }
  final only = 'Only one thing differs: $parts.';
  final many = one
      ? 'What differs: $parts.'
      : '${differs.length} things differ: $parts. Change one at a time to find out.';
  if (chance) {
    return Notice(
      Icons.casino_outlined,
      'A difference here can be chance.',
      '${one ? only : many} A model answers a little differently each time, and a version tried each test case only once. With :3 after the model’s name, the command tries each three times.',
    );
  }
  return cause
      ? Notice(
          Icons.check_circle_outline,
          only,
          'So a difference in the results comes from it.${seen.permission == null ? ' No real model ran.' : ''}',
          good: true,
        )
      : Notice(Icons.help_outline, 'Nobody can tell what helped.', many);
}
