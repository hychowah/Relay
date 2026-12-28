// Desktop only. Words for what Relay gives of a test case: its codes, the names
// of projects and where a value holds.
import 'package:material_ui/material_ui.dart';

import '../relay_api.dart';

/// Who or what made a report, by its icon and in words.
({IconData icon, String words}) reportedBy(Json report) {
  final user = report['by'] == 'user';
  return report['kind'] == 'project'
      ? (
          icon: Icons.inventory_2_outlined,
          words:
              '${user ? 'You' : 'The agent'} put the question in another project',
        )
      : (
          icon: user ? Icons.thumb_down_outlined : Icons.smart_toy_outlined,
          words: '${user ? 'You' : 'The agent'} marked the answer',
        );
}

/// Why nothing of a test case can be shown now.
String whyUnavailable(Object? reason) => switch (reason) {
  'trash' => 'Its chat is in Trash. Restore the chat to use the test again.',
  'project' => 'Its question is in another project now.',
  _ => 'Something it needs is no longer there.',
};

/// What a replay of a test case lacks, in words.
String whatItLacks(String word) =>
    const {
      'question': 'your question says something you have forgotten',
      'search': 'Relay no longer has the words of a search it made',
      'changed': 'what Relay could look up changed before it answered',
      'messages': 'a message in between says something you have forgotten',
      'step': 'Relay did not record what this answer was given',
      'values': 'some values from that time are gone',
      'page': 'the project page from that time is gone',
      'source': 'nobody has said which message decided it',
      'bot': 'the bot’s text has changed since',
      'tools':
          'a reply used an app or a screenshot, and that cannot be repeated',
      'calls': 'not all that the model did then was recorded',
    }[word] ??
    'something from that time is missing';

/// Why a text cannot be shown.
String whyNoText(Object? reason) => switch (reason) {
  'forgotten' => 'You have forgotten this.',
  'trash' => 'In Trash.',
  'project' => 'In another project now.',
  _ => 'Gone.',
};

const checkRoles = {
  'flagged': 'The same question',
  'next use': 'Asked in a new chat',
  'control': 'Must stay right',
};

/// What kind of question it is.
String roleName(Object? role) => checkRoles[role] ?? 'Another kind of question';

/// The name of a project, by the names that are known.
String projectName(Map<String, String> projects, Object? id) =>
    id == null ? 'no project' : projects[id] ?? 'another project';

/// Where a value holds, such as "housing, only for bench prototype, in Hand".
String placeOf(Json value, Map<String, String> projects) => [
  value['key'],
  if (value['appliesTo'] case final String only when only.isNotEmpty)
    'only for $only',
  if (value['projectId'] != null)
    'in ${projectName(projects, value['projectId'])}',
  if (value['botId'] != null) 'for one bot',
].join(', ');
