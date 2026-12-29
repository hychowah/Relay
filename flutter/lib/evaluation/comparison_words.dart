// Desktop only. The looks and words for the results of a comparison. A word that
// is not known here gets a general sentence.
import 'package:material_ui/material_ui.dart';

import '../relay_api.dart';
import 'case_words.dart';
import 'compared.dart';
import 'test_case_parts.dart';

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

/// What it took to give the model what a check needs. Null where Relay did not
/// record it.
String? whatItTook(Json check) {
  final Json? measured = check['measured'];
  if (measured == null) return null;
  final places = [
    for (final place in (measured['places'] as List).cast<Json>())
      'number ${place['at']} of ${place['of']} ${switch (place['by']) {
        'context' => 'in what every answer gets',
        'memory_search' => 'in a search',
        'project_read' => 'in another project that was read',
        _ => 'in a place that this app does not know',
      }}',
  ];
  final conflicting = measured['conflicting'] as int;
  return [
    'It gave ${plural(measured['memories'] as int, 'memory', 'memories')}, ${plural(measured['characters'] as int, 'character')} in all, in ${(measured['ms'] as num).toStringAsFixed(1)} ms.',
    if (places.isNotEmpty) 'The needed one was ${places.join(' and ')}.',
    if (conflicting > 0)
      '${plural(conflicting, 'value')} beside it ${conflicting == 1 ? 'says' : 'say'} something else of the same thing, or ${conflicting == 1 ? 'is' : 'are'} not to be used here. That can be right, as with an exception to a general value.',
  ].join(' ');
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
