// Desktop only. The reports in a test case, and putting some of them in a new
// one when they are about another problem.
import 'package:material_ui/material_ui.dart';

import '../relay_api.dart';
import 'case_words.dart';
import 'test_case_parts.dart';

class CaseReports extends StatefulWidget {
  const CaseReports({
    super.key,
    required this.reports,
    required this.busy,
    required this.onSplit,
  });
  final List<Json> reports;
  final bool busy;

  /// Hears the ids of the reports that belong in a new test.
  final void Function(List<int> reports) onSplit;
  @override
  State<CaseReports> createState() => _CaseReportsState();
}

class _CaseReportsState extends State<CaseReports> {
  /// The reports to put in a new test, while the user picks them.
  Set<int>? splitting;

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    spacing: 6,
    children: [
      Text(
        'Reports (${widget.reports.length})',
        style: Theme.of(context).textTheme.titleSmall,
      ),
      for (final report in widget.reports) _report(context, report),
      if (widget.reports.length > 1) _split(context),
    ],
  );

  Widget _report(BuildContext context, Json report) {
    final by = reportedBy(report), id = report['id'] as int;
    final note = report['note'];
    final body = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          note == null
              ? '${by.words}. ${whyNoText('forgotten')}'
              : note == ''
              ? by.words
              : '${by.words}: “$note”',
        ),
        Text(
          '${shortTime(report['at'] as String)}'
          '${report['withdrawnAt'] == null ? '' : ' · taken back'}',
          style: Theme.of(context).textTheme.bodySmall,
        ),
      ],
    );
    final picked = splitting;
    if (picked == null) {
      return Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        spacing: 8,
        children: [
          Icon(by.icon),
          Expanded(child: body),
        ],
      );
    }
    return CheckboxListTile(
      controlAffinity: ListTileControlAffinity.leading,
      contentPadding: EdgeInsets.zero,
      title: body,
      value: picked.contains(id),
      onChanged: (on) =>
          setState(() => on! ? picked.add(id) : picked.remove(id)),
    );
  }

  Widget _split(BuildContext context) {
    final picked = splitting;
    if (picked == null) {
      return Wrap(
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          Text(
            'Are these different problems?',
            style: Theme.of(context).textTheme.bodySmall,
          ),
          TextButton(
            onPressed: widget.busy
                ? null
                : () => setState(() => splitting = {}),
            child: const Text('Split into two tests'),
          ),
        ],
      );
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          'Tick the reports that belong in a new test. At least one stays here.',
          style: Theme.of(context).textTheme.bodySmall,
        ),
        Wrap(
          spacing: 6,
          children: [
            FilledButton(
              onPressed:
                  widget.busy ||
                      picked.isEmpty ||
                      picked.length >= widget.reports.length
                  ? null
                  : () => widget.onSplit(picked.toList()),
              child: const Text('Move to a new test'),
            ),
            TextButton(
              onPressed: () => setState(() => splitting = null),
              child: const Text('Cancel'),
            ),
          ],
        ),
      ],
    );
  }
}
