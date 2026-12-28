// Desktop only. What happened in a test case, told from what Relay recorded:
// one sentence on what went wrong, and each step with its time.
import 'package:material_ui/material_ui.dart';

import '../relay_api.dart';
import 'case_words.dart';
import 'seen_case.dart';
import 'test_case_parts.dart';

String _short(String text) {
  final line = text.replaceAll(RegExp(r'\s+'), ' ').trim();
  return line.length <= 80 ? line : '${line.substring(0, 80).trimRight()}…';
}

/// Such as "2 seconds" or "3 minutes".
String howLong(Duration time) {
  if (time.inMinutes >= 120) return plural(time.inHours, 'hour');
  if (time.inSeconds >= 120) return plural(time.inMinutes, 'minute');
  if (time.inSeconds >= 10) return plural(time.inSeconds, 'second');
  final seconds = (time.inMilliseconds / 1000).toStringAsFixed(1);
  return seconds.endsWith('.0')
      ? plural(int.parse(seconds.split('.').first), 'second')
      : '$seconds seconds';
}

/// How long after the choice of what the answer could use [value] was saved, if
/// it was after it.
Duration? _late(SeenCase seen, Json value) {
  final chosen = seen.chosenAt, saved = timeOf(value['savedAt']);
  if (chosen == null || saved == null || !saved.isAfter(chosen)) return null;
  return saved.difference(chosen);
}

/// One sentence on what went wrong. It says "if", because the right value is
/// still a proposal. Null when there is nothing to say of it.
Notice? whatWentWrong(SeenCase seen) {
  Notice say(IconData icon, String strong, String text) =>
      Notice(icon, strong, text);
  final right = seen.right, inputs = seen.inputs;
  if (inputs == null) return null;
  if (right == null) {
    // Not where the user removed all that Relay proposed.
    if (seen.checks.isNotEmpty || seen.data['expected']?['by'] == 'user') {
      return null;
    }
    if (seen.source != null) {
      return say(
        Icons.bookmark_remove_outlined,
        'Relay found no right value.',
        'It proposes none from the message that decided it. Add a question, or choose another message.',
      );
    }
    return seen.chosenAt == null
        ? say(
            Icons.help_outline,
            'Relay cannot tell.',
            'It did not record what this answer was given.',
          )
        : say(
            Icons.help_outline,
            'Relay found no right value.',
            'Choose the message that decided it, or add a question.',
          );
  }
  if (right['unavailable'] != null) return null;
  final content = 'If “${_short(right['content'] as String)}” is right,';
  if (!right.containsKey('versionId')) {
    return say(
      Icons.help_outline,
      'Relay cannot tell.',
      'The right answer is in your words, and Relay does not know when it had it.',
    );
  }
  if (seen.chosenAt == null) {
    return say(
      Icons.help_outline,
      'Relay cannot tell.',
      'It did not record what this answer was given.',
    );
  }
  if (_late(seen, right) case final late?) {
    return say(
      Icons.schedule,
      'Saved too late.',
      '$content Relay saved it ${howLong(late)} after it chose what the answer could use.',
    );
  }
  if (seen.given.contains(right['versionId'])) {
    return say(
      Icons.question_answer_outlined,
      'Given, but not used.',
      '$content the model had it and answered something else.',
    );
  }
  final place = right['projectId'], asked = inputs['project'];
  if (place != null && asked != null && place != asked['id']) {
    return say(
      Icons.inventory_2_outlined,
      'In another project.',
      '$content Relay had it, but in ${seen.project(place)}, and the question was in ${seen.project(asked['id'])}.',
    );
  }
  if (right['botId'] != null && right['botId'] != inputs['bot']?['id']) {
    return say(
      Icons.smart_toy_outlined,
      'For another bot.',
      '$content Relay had it, but only for another bot.',
    );
  }
  return say(
    Icons.filter_alt_outlined,
    'Not chosen.',
    '$content Relay had it and did not give it to the model.',
  );
}

typedef _Step = ({
  DateTime? at,
  IconData icon,
  String title,
  List<String> texts,
  bool late,
});

/// Each step from the message that decided the matter to the last report.
class CaseStory extends StatefulWidget {
  const CaseStory(this.seen, {super.key});
  final SeenCase seen;
  @override
  State<CaseStory> createState() => _CaseStoryState();
}

class _CaseStoryState extends State<CaseStory> {
  static const _choice = Icons.auto_awesome;
  bool all = false;
  SeenCase get seen => widget.seen;

  String quote(Json message) => message['unavailable'] == null
      ? '“${message['text']}”'
      : whyNoText(message['unavailable']);

  /// What the answer could use, or with [all] also what else was found.
  List<String> chosen() {
    final given = [
      for (final id in seen.given) seen.fact({'versionId': id}),
    ];
    final shown = given.where((value) => value['unavailable'] == null);
    final page = seen.data['page'] as Json?;
    final found = {
      for (final read in seen.reads) ...[
        ...((read['returned'] ?? const []) as List).cast<String>(),
        if (read['leftOut'] case final List left) ...left.cast<String>(),
      ],
    }.difference(seen.given.toSet());
    final searches = ((seen.data['searches'] ?? const []) as List).cast<Json>();
    return [
      if (given.isEmpty) 'No value from memory',
      for (final value in all ? shown : shown.take(6))
        '${placeOf(value, seen.projects)}: ${value['content']}',
      if (!all && shown.length > 6) 'and ${shown.length - 6} more',
      if (given.length > shown.length)
        '${plural(given.length - shown.length, 'value')} that Relay has no more',
      if (page != null && (page['version'] as int) > 0)
        'the page of ${page['project']}, version ${page['version']}'
            '${all ? ': ${page['text'] ?? 'its text cannot be shown'}' : ''}',
      if (all) ...[
        for (final id in found)
          if (seen.fact({'versionId': id}) case final value)
            value['unavailable'] == null
                ? 'Found, but left out: ${placeOf(value, seen.projects)}: ${value['content']}'
                : 'Found, but left out: a value that Relay has no more',
        for (final search in searches)
          'It searched memory for ${search['unavailable'] == null ? '“${search['query']}”' : 'words that cannot be shown'}',
        'Relay’s version then: ${(seen.inputs?['releaseId'] as String?)?.substring(0, 8) ?? 'not recorded'}',
      ],
    ];
  }

  List<_Step> steps() {
    final data = seen.data, inputs = seen.inputs;
    final question = data['question'] as Json?,
        answer = data['answer'] as Json?;
    final chosenAt = seen.chosenAt, asked = inputs?['project'];
    final source = seen.source, right = seen.right;
    final before = DateTime.fromMillisecondsSinceEpoch(0);
    final steps = <({DateTime sort, _Step step})>[];
    void add(
      IconData icon,
      String title,
      List<String> texts, {
      Object? at,
      DateTime? otherwise,
      bool late = false,
    }) {
      final time = timeOf(at);
      steps.add((
        sort: time ?? otherwise ?? before,
        step: (at: time, icon: icon, title: title, texts: texts, late: late),
      ));
    }

    if (source != null && source != question?['id']) {
      final said = seen.message(source);
      add(
        Icons.chat_bubble_outline,
        said['chatId'] == null || said['chatId'] == data['chatId']
            ? 'You said'
            : 'You said, in another chat',
        [quote(said)],
        at: said['at'],
      );
    }
    if (question != null) {
      add(
        Icons.chat_bubble_outline,
        asked?['id'] == null
            ? 'You asked'
            : 'You asked, in ${seen.project(asked['id'])}',
        [quote(question)],
        at: question['at'],
        otherwise: chosenAt,
      );
    }
    final asking = timeOf(question?['at']);
    if (inputs != null) {
      add(
        _choice,
        'Relay chose what the answer could use',
        chosenAt == null ? ['Not recorded.'] : chosen(),
        at: inputs['cutoff']?['at'],
        otherwise: asking,
      );
    }
    if (answer != null) {
      add(
        Icons.reply,
        'Relay answered',
        [quote(answer)],
        at: answer['at'],
        otherwise: chosenAt ?? asking,
      );
    }
    if (right != null && right['savedAt'] != null) {
      final late = _late(seen, right);
      add(
        late == null ? Icons.bookmark_added_outlined : Icons.schedule,
        late == null
            ? 'Relay saved the right value'
            : 'Saved ${howLong(late)} too late',
        ['${placeOf(right, seen.projects)}: ${right['content']}'],
        at: right['savedAt'],
        late: late != null,
      );
    }
    for (final report in seen.reports) {
      final by = reportedBy(report), note = report['note'];
      add(
        by.icon,
        report['withdrawnAt'] == null
            ? by.words
            : '${by.words}, and took it back',
        [
          if (note == null)
            whyNoText('forgotten')
          else if (note != '')
            '“$note”',
          if (report['moved'] case final Json moved)
            'To ${seen.project(moved['after']['projectId'])}',
        ],
        at: report['at'],
      );
    }
    final order = steps.indexed.toList()
      ..sort((a, b) {
        final time = a.$2.sort.compareTo(b.$2.sort);
        return time == 0 ? a.$1 - b.$1 : time;
      });
    return [for (final (_, item) in order) item.step];
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), colors = theme.colorScheme;
    final small = theme.textTheme.bodySmall!;
    final told = steps(), days = <String>{};
    final cut = seen.chosenAt == null
        ? -1
        : told.indexWhere((step) => step.icon == _choice);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Expanded(
              child: Text('What happened', style: theme.textTheme.titleSmall),
            ),
            TextButton(
              onPressed: () => setState(() => all = !all),
              child: Text(all ? 'Show less' : 'Show all'),
            ),
          ],
        ),
        for (final (index, step) in told.indexed) ...[
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 6),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              spacing: 10,
              children: [
                SizedBox(
                  width: 62,
                  child: step.at == null
                      ? null
                      : Text(
                          [
                            if (days.add(shortTime('${step.at}', day: true)))
                              shortTime('${step.at}', day: true),
                            clock(step.at!),
                          ].join('\n'),
                          style: small,
                        ),
                ),
                Icon(
                  step.icon,
                  size: 18,
                  color: step.late ? colors.late : null,
                ),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        step.title,
                        style: step.late
                            ? small.copyWith(
                                color: colors.late,
                                fontWeight: FontWeight.w600,
                              )
                            : small,
                      ),
                      for (final text in step.texts)
                        Text(
                          text,
                          maxLines: all ? null : 5,
                          overflow: all ? null : TextOverflow.ellipsis,
                        ),
                    ],
                  ),
                ),
              ],
            ),
          ),
          if (index == cut)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 4),
              child: Row(
                spacing: 8,
                children: [
                  Expanded(child: _dash(colors.primary)),
                  Flexible(
                    flex: 4,
                    child: Text(
                      'Nothing saved below this line could be used',
                      textAlign: TextAlign.center,
                      style: small.copyWith(
                        color: colors.primary,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                  Expanded(child: _dash(colors.primary)),
                ],
              ),
            ),
        ],
      ],
    );
  }

  Widget _dash(Color color) => LayoutBuilder(
    builder: (context, size) => Row(
      mainAxisAlignment: MainAxisAlignment.spaceBetween,
      children: [
        for (var i = 0; i < size.maxWidth ~/ 10; i++)
          SizedBox(width: 5, height: 2, child: ColoredBox(color: color)),
      ],
    ),
  );
}
