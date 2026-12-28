// Desktop only. The user says whether one result is right, without being told
// which version it is from: nothing here depends on that.
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../relay_api.dart';
import 'asked_and_given.dart';
import 'compared.dart';
import 'test_case_parts.dart';

/// One result to judge at a time, with the two answers at the foot.
class Judging extends StatelessWidget {
  const Judging({
    super.key,
    required this.result,
    required this.item,
    required this.projects,
    required this.place,
    required this.hidesReply,
    required this.onJudge,
    required this.onShow,
  });

  final ToJudge result;

  /// What was found for the check, or null until it is read.
  final Json? item;
  final Map<String, String> projects;

  /// Such as "1 of 2".
  final String place;

  /// Only some versions have a reply, so it would tell them apart.
  final bool hidesReply;
  final void Function(String result) onJudge;

  /// Shows the results before all is judged.
  final VoidCallback onShow;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), colors = theme.colorScheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Expanded(
          child: SingleChildScrollView(
            // So that Page Down works wherever the keyboard is.
            primary: true,
            // Another result begins at its top.
            key: ValueKey(result),
            padding: const EdgeInsets.fromLTRB(22, 0, 22, 16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              spacing: 6,
              children: [
                Text(
                  'Please judge: $place',
                  style: theme.textTheme.titleMedium,
                ),
                Text(
                  'Relay cannot tell by itself whether this version did right. You see which version it was, and all results, after the last one.',
                  style: theme.textTheme.bodySmall,
                ),
                const SizedBox(height: 4),
                if (item case final item?) ...[
                  CaseCard(children: [AskedAndExpected(item, projects)]),
                  const SizedBox(height: 6),
                  CaseCard(
                    children: [
                      WhatItGave(item, projects, hidesReply: hidesReply),
                    ],
                  ),
                ] else
                  const LinearProgressIndicator(),
              ],
            ),
          ),
        ),
        const Divider(),
        Padding(
          padding: const EdgeInsets.fromLTRB(22, 10, 22, 12),
          // They stay when the next one comes, and so does the keyboard.
          child: Focus(
            canRequestFocus: false,
            skipTraversal: true,
            // A key that is held down judges one result, and not the next too.
            onKeyEvent: (_, event) => event is KeyRepeatEvent
                ? KeyEventResult.handled
                : KeyEventResult.ignored,
            child: Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                for (final (result, label, icon, color) in [
                  ('right', 'Right', Icons.check_circle, colors.right),
                  ('wrong', 'Wrong', Icons.cancel, colors.error),
                ])
                  OutlinedButton.icon(
                    onPressed: () => onJudge(result),
                    icon: Icon(icon, size: 16, color: color),
                    label: Text(label),
                  ),
                TextButton(
                  onPressed: onShow,
                  child: const Text('Show the results now'),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}
