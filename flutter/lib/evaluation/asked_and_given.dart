// Desktop only. The texts of one result: what was asked and expected, and what a
// version found, gave and replied.
import 'package:material_ui/material_ui.dart';

import '../relay_api.dart';
import 'case_words.dart';
import 'test_case_parts.dart';

/// What was asked and expected in one check.
class AskedAndExpected extends StatelessWidget {
  const AskedAndExpected(this.item, this.projects, {super.key, this.role});
  final Json item;
  final Map<String, String> projects;
  final Object? role;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), colors = theme.colorScheme;
    final asked = item['question'] as Json;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 4,
      children: [
        if (role != null)
          Text(roleName(role), style: theme.textTheme.bodySmall),
        Text(asked['text'] as String),
        ProjectLine(projectName(projects, asked['projectId'])),
        if (item['expects'] case final Json value)
          ValueLine(
            Icons.check_circle,
            colors.right,
            'Expected: ',
            value,
            projects,
          )
        else
          const IconLine(
            Icons.bookmark_remove_outlined,
            null,
            'Expected: ',
            'nothing should be saved from this message',
          ),
        for (final value in (item['forbids'] as List).cast<Json>())
          ValueLine(Icons.cancel, colors.error, 'Wrong: ', value, projects),
      ],
    );
  }
}

/// A value of memory's or of a version's own, with what it belongs to.
class ValueLine extends StatelessWidget {
  const ValueLine(
    this.icon,
    this.color,
    this.label,
    this.value,
    this.projects, {
    super.key,
  });
  final IconData icon;
  final Color? color;
  final String label;
  final Json value;
  final Map<String, String> projects;

  @override
  Widget build(BuildContext context) => value['unavailable'] != null
      ? IconLine(
          Icons.bookmark_remove_outlined,
          null,
          label,
          whyNoText(value['unavailable']),
        )
      : Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            IconLine(icon, color, label, value['content'] as String),
            Padding(
              padding: const EdgeInsets.only(left: 23),
              child: Text(
                placeOf(value, projects),
                style: Theme.of(context).textTheme.bodySmall,
              ),
            ),
          ],
        );
}

/// What a version found, saved and replied for one check.
class WhatItGave extends StatelessWidget {
  const WhatItGave(
    this.item,
    this.projects, {
    super.key,
    this.hidesReply = false,
  });
  final Json item;
  final Map<String, String> projects;

  /// Whether a reply, or that there is none, would tell the version.
  final bool hidesReply;

  @override
  Widget build(BuildContext context) {
    final titles = Theme.of(context).textTheme.titleSmall;
    final given = (item['given'] as List).cast<Json>();
    // The two lists hold the same value as equal text.
    final had = {for (final value in given) '$value'};
    final leftOut = [
      for (final value in (item['retrieved'] as List).cast<Json>())
        if (!had.contains('$value')) value,
    ];
    List<Widget> part(String title, List<Json> values) => [
      Text(title, style: titles),
      if (values.isEmpty) const Text('Nothing.'),
      for (final value in values)
        ValueLine(Icons.bookmark_outline, null, '', value, projects),
    ];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 4,
      children: [
        if (item['saved'] case final List saved)
          ...part('It saved from the message', saved.cast()),
        ...part('It gave the model', given),
        if (leftOut.isNotEmpty) ...part('It found, but left out', leftOut),
        if (hidesReply)
          _HiddenReply(item['reply'] as String?)
        else if (item['reply'] case final String reply)
          _Reply(reply),
      ],
    );
  }
}

class _Reply extends StatelessWidget {
  const _Reply(this.text);

  /// Null where no model was asked.
  final String? text;

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    spacing: 4,
    children: [
      Text('The model replied', style: Theme.of(context).textTheme.titleSmall),
      Text(switch (text) {
        null => 'No model was asked. The original calls were played back.',
        '' => 'Nothing.',
        final reply => '“$reply”',
      }),
    ],
  );
}

/// The reply, once the user asks for it although it can tell the version.
class _HiddenReply extends StatefulWidget {
  const _HiddenReply(this.text);
  final String? text;
  @override
  State<_HiddenReply> createState() => _HiddenReplyState();
}

class _HiddenReplyState extends State<_HiddenReply> {
  bool open = false;

  @override
  Widget build(BuildContext context) => open
      ? _Reply(widget.text)
      : Align(
          alignment: Alignment.centerLeft,
          child: TextButton(
            onPressed: () => setState(() => open = true),
            child: const Text('Show the reply. It can tell the version.'),
          ),
        );
}
