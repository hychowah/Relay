// Desktop only. A test case as Relay gives it.
import '../relay_api.dart';
import 'case_words.dart';

/// A test case as Relay gives it, with the [projects]' names by their ids.
class SeenCase {
  SeenCase(this.data, this.projects);
  final Json data;
  final Map<String, String> projects;

  Json? get inputs => data['inputs']?['data'];
  Json? get expected => data['expected']?['data'];
  List<Json> get checks =>
      ((expected?['checks'] ?? const []) as List).cast<Json>();
  String? get source => expected?['source'];
  List<Json> get reports => (data['reports'] as List).cast<Json>();

  String project(Object? id) => projectName(projects, id);

  Json? _named(String list, String key, Object? id) =>
      ((data[list] ?? const []) as List)
          .cast<Json>()
          .where((item) => item[key] == id)
          .firstOrNull;

  /// One of the user's messages, with its `text` or why it is `unavailable`.
  Json message(Object? id) =>
      (data['question']?['id'] == id ? data['question'] as Json? : null) ??
      _named('messages', 'id', id) ??
      {'id': id, 'unavailable': 'gone'};

  /// What a check expects or forbids: its `content`, or why it is
  /// `unavailable`. A value of memory's also has when it was said and saved.
  Json fact(Json fact) => fact['forgotten'] == true
      ? {'unavailable': 'forgotten'}
      : fact.containsKey('versionId')
      ? _named('values', 'versionId', fact['versionId']) ??
            {'unavailable': 'gone'}
      : fact;

  /// What a check asks: its `text` with the `projectId` that it is asked in,
  /// or why it is `unavailable`.
  Json question(Json check) {
    final asked = check['question'] as Json;
    if (asked['forgotten'] == true) return {'unavailable': 'forgotten'};
    if (!asked.containsKey('messageId')) return asked;
    return {
      ...message(asked['messageId']),
      if (asked['messageId'] == inputs?['questionId'] &&
          inputs?['project'] != null)
        'projectId': inputs!['project']['id'],
    };
  }

  /// The value of memory's that the answer should have had, if a check says it.
  Json? get right {
    for (final role in const ['flagged', 'next use']) {
      for (final check in checks) {
        if (check['role'] == role && check['expects'] != null) {
          return fact(check['expects'] as Json);
        }
      }
    }
    return null;
  }

  /// Whether nothing that a check needs is gone.
  bool counts(Json check) =>
      !((data['unusable'] ?? const []) as List).contains(check['id']);

  /// Confirmed, but used only when it is named.
  bool get heldBack => data['membership']?['data']?['set'] == 'unseen';

  DateTime? get chosenAt => timeOf(inputs?['cutoff']?['at']);
  List<Json> get reads => ((inputs?['reads'] ?? const []) as List).cast<Json>();

  /// The ids of the values that the model was given, each once.
  List<String> get given =>
      {for (final read in reads) ...(read['included'] as List).cast<String>()}
          .toList();
}

/// The time that Relay gives as text.
DateTime? timeOf(Object? iso) => iso == null ? null : DateTime.parse('$iso');
