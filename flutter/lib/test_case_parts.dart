// Desktop only. What the screens of Test cases share: their colours, chips,
// notices, dates, and how a report is named.
import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'relay_api.dart';

/// Colours that the theme has no name for. Each comes with an icon or a word.
extension CaseColors on ColorScheme {
  bool get _dark => brightness == Brightness.dark;
  Color get right => _dark ? const Color(0xff81c784) : const Color(0xff2e7d32);
  Color get late => _dark ? const Color(0xffe6b95c) : const Color(0xff8a5a00);
  Color get lateFill =>
      _dark ? const Color(0xff332a17) : const Color(0xfffdf3dc);
}

const _months = [
  ...['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'],
  ...['Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
];

/// A server's time here, such as "27 Dec, 10:05", with the year when it is not
/// this one.
String shortTime(String iso) {
  final time = DateTime.parse(iso).toLocal();
  String two(int value) => value.toString().padLeft(2, '0');
  final year = time.year == DateTime.now().year ? '' : ' ${time.year}';
  return '${time.day} ${_months[time.month - 1]}$year, '
      '${two(time.hour)}:${two(time.minute)}';
}

String plural(int count, String one) => '$count $one${count == 1 ? '' : 's'}';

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

/// The state of a row or a screen: an icon and a word, in [color] when it asks
/// for something.
class StateChip extends StatelessWidget {
  const StateChip(this.icon, this.label, {super.key, this.color, this.fill});
  final IconData icon;
  final String label;
  final Color? color, fill;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsets.fromLTRB(7, 2, 10, 2),
      decoration: BoxDecoration(
        color: fill,
        border: Border.all(color: color ?? colors.outline),
        borderRadius: BorderRadius.circular(20),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        spacing: 5,
        children: [
          Icon(icon, size: 14, color: color ?? colors.onSurfaceVariant),
          Text(
            label,
            style: TextStyle(
              fontSize: 12,
              fontWeight: FontWeight.w500,
              color: color ?? colors.onSurface,
            ),
          ),
        ],
      ),
    );
  }
}

/// A line that must not be missed, across the window. [strong] comes first.
class Notice extends StatelessWidget {
  const Notice(this.icon, this.strong, this.text, {super.key});
  final IconData icon;
  final String strong, text;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
      decoration: BoxDecoration(
        color: colors.lateFill,
        border: Border.all(color: colors.late),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Row(
        spacing: 10,
        children: [
          Icon(icon, size: 20, color: colors.late),
          Expanded(
            child: Text.rich(
              TextSpan(
                children: [
                  TextSpan(
                    text: '$strong ',
                    style: TextStyle(
                      fontWeight: FontWeight.w600,
                      color: colors.late,
                    ),
                  ),
                  TextSpan(text: text),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// A command to run on the computer that Relay is on.
class CommandToCopy extends StatefulWidget {
  const CommandToCopy(this.command, {super.key});
  final String command;
  @override
  State<CommandToCopy> createState() => _CommandToCopyState();
}

class _CommandToCopyState extends State<CommandToCopy> {
  Timer? copied;

  @override
  void dispose() {
    copied?.cancel();
    super.dispose();
  }

  Future<void> copy() async {
    await Clipboard.setData(ClipboardData(text: widget.command));
    if (!mounted) return;
    copied?.cancel();
    setState(
      () => copied = Timer(
        const Duration(seconds: 2),
        () => setState(() => copied = null),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsets.fromLTRB(12, 4, 6, 4),
      decoration: BoxDecoration(
        color: colors.surfaceContainerHighest,
        border: Border.all(color: colors.outline),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Row(
        spacing: 10,
        children: [
          const Icon(Icons.terminal, size: 18),
          Expanded(
            child: SelectableText(
              widget.command,
              style: const TextStyle(fontFamily: 'Menlo', fontSize: 12),
            ),
          ),
          TextButton.icon(
            onPressed: copy,
            icon: Icon(copied == null ? Icons.copy : Icons.check, size: 16),
            label: Text(copied == null ? 'Copy' : 'Copied'),
          ),
        ],
      ),
    );
  }
}
