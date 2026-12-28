// Desktop only. Plain names for the versions of memory in a comparison.
import 'package:material_ui/material_ui.dart';

import '../relay_api.dart';

/// What each part of memory decides, as in "with another schedule".
const _parts = {
  'memory': 'memory',
  'routing': 'choice of project',
  'extraction': 'way to read your words',
  'schedule': 'schedule',
  'updates': 'rule for which value stands',
  'search': 'search',
  'ranking': 'order of results',
  'context': 'choice of what fits',
};

/// A version as the command named it: `[model[:times]][@build][+part=build]`,
/// where no build, or `.`, is the folder that the command ran in.
({String build, Map<String, String> parts}) _read(String name) {
  final [first, ...parts] = name.split(RegExp(r'\+(?=[a-z]+=)'));
  final at = first.indexOf('@');
  return (
    build: at < 0 ? '.' : first.substring(at + 1).trim(),
    parts: {
      for (final part in parts)
        part.substring(0, part.indexOf('=')): part
            .substring(part.indexOf('=') + 1)
            .trim(),
    },
  );
}

String _build(String build) {
  if (build == '.') return 'The version in the command’s folder';
  if (RegExp(r'^[0-9a-f]{8,64}$').hasMatch(build)) {
    return 'The kept release ${build.substring(0, 8)}';
  }
  final folder = build.split(RegExp(r'[/\\]')).lastWhere((s) => s.isNotEmpty);
  return 'The version in the folder “$folder”';
}

/// A plain name for each of a comparison's [sides]. A later one of the same
/// build as the first says only what is not the same in it.
List<String> versionNames(List<Json> sides) {
  final read = [for (final side in sides) _read(side['name'] as String)];
  final models = {for (final side in sides) side['model'] as String?};
  return [
    for (final (index, (:build, :parts)) in read.indexed)
      () {
        final same = index > 0 && build == read.first.build;
        final base = same ? read.first.parts : const <String, String>{};
        final changed = {
          ...base.keys,
          ...parts.keys,
        }.where((part) => base[part] != parts[part]);
        final model = sides[index]['model'];
        final others = [
          if (changed.length == 1)
            'another ${_parts[changed.single] ?? changed.single}',
          if (changed.length > 1) '${changed.length} other parts',
          if (models.length > 1)
            model == 'recorded'
                ? 'the original calls played back'
                : 'the model $model',
        ].join(' and ');
        final name = same ? 'The same' : _build(build);
        return others.isEmpty ? name : '$name, with $others';
      }(),
  ];
}

/// The letter that stands for a version wherever its name does not fit.
String versionLetter(int index) => 'ABCD'[index];

/// A version by its letter and plain [name], with the [words] of the command
/// small below, since two versions can have the same name.
class VersionLabel extends StatelessWidget {
  const VersionLabel(this.index, this.name, this.words, {super.key});
  final int index;
  final String name, words;

  @override
  Widget build(BuildContext context) => Row(
    crossAxisAlignment: CrossAxisAlignment.start,
    spacing: 8,
    children: [
      VersionLetter(index),
      Expanded(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(name),
            Text(
              words,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: Theme.of(context).textTheme.bodySmall!
                  .copyWith(fontFamily: 'Menlo', fontSize: 11),
            ),
          ],
        ),
      ),
    ],
  );
}

/// The first version is filled and the others are in outline.
class VersionLetter extends StatelessWidget {
  const VersionLetter(this.index, {super.key});
  final int index;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Container(
      width: 20,
      height: 20,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: index == 0 ? colors.onSurface : null,
        border: Border.all(color: colors.onSurface, width: 2),
        borderRadius: BorderRadius.circular(5),
      ),
      child: Text(
        versionLetter(index),
        style: TextStyle(
          fontSize: 11,
          height: 1,
          fontWeight: FontWeight.w700,
          color: index == 0 ? colors.surface : colors.onSurface,
        ),
      ),
    );
  }
}
