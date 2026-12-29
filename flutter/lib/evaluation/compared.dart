// Desktop only. A comparison of versions of memory as Relay gives it.
import '../relay_api.dart';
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

  /// Relay's own time, and until when a press on what is shown counts. Only
  /// while it waits.
  ({int now, int until})? get offer => switch (data['offer']) {
    {'now': final int now, 'until': final int until} => (
      now: now,
      until: until,
    ),
    _ => null,
  };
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
  late final times = sides.fold(0, (sum, side) => sum + (side['times'] as int));

  static List<Json> tries(Json item) => (item['sides'] as List).cast<Json>();
  static List<Json> checks(Json tried) =>
      (tried['checks'] as List).cast<Json>();

  /// Whether some version still tries it, or will.
  bool isUnderWay(Json item) =>
      running &&
      tries(
        item,
      ).any((tried) => const {'waiting', 'running'}.contains(tried['status']));

  /// The checks of a test case that count, by their ids. None where Relay is
  /// older and does not name them.
  static List<String> counted(Json item) =>
      ((item['counted'] ?? const []) as List).cast<String>();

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
