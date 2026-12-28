// Desktop only. What the screens of Test cases share: how they read again and
// send, their colours, chips, notices, dates, and how a report is named.
import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'relay_api.dart';

/// How a screen keeps what it shows as it is in Relay: it reads that when it
/// opens and every few seconds, and sends changes one at a time.
mixin KeptFresh<W extends StatefulWidget> on State<W> {
  late final Timer _timer;
  Future<void>? _reading, _next;
  int _sent = 0;

  /// Why the last read failed.
  Object? error;

  /// A change is under way.
  bool busy = false;

  /// Reads, and gives what then to show.
  Future<VoidCallback> load();

  /// Whether another screen is open over this one, so that nothing is read.
  bool get covered => false;

  @override
  void initState() {
    super.initState();
    unawaited(read());
    _timer = Timer.periodic(const Duration(seconds: 5), (_) {
      if (_reading == null) unawaited(read());
    });
  }

  @override
  void dispose() {
    _timer.cancel();
    super.dispose();
  }

  /// Reads now, or after the read that is under way, since that can have begun
  /// before what is to be seen.
  Future<void> read() => _reading == null
      ? _reading = _read().whenComplete(() => _reading = null)
      : _next ??= _reading!.then((_) {
          _next = null;
          return read();
        });

  /// Shows nothing of a read that is under way.
  void dropRead() => _sent++;

  Future<void> _read() async {
    if (busy || covered || !mounted) return;
    // What was asked before a change was sent does not have it.
    final sent = _sent;
    try {
      final show = await load();
      if (mounted && sent == _sent) {
        setState(() {
          show();
          error = null;
        });
      }
    } catch (e) {
      if (mounted && sent == _sent) setState(() => error = e);
    }
  }

  /// Sends a change, unless one is under way, and shows its answer with [then].
  /// When Relay refuses or does not answer, [refused] says so and it is read
  /// again.
  Future<void> send<T>(
    Future<T> Function() change,
    void Function(T answer) then, {
    required void Function(Object error) refused,
  }) async {
    if (busy) return;
    setState(() {
      busy = true;
      dropRead();
    });
    Object? failed;
    T? answer;
    try {
      answer = await change();
    } catch (e) {
      failed = e;
    }
    if (!mounted) return;
    setState(() {
      busy = false;
      failed == null ? then(answer as T) : refused(failed);
    });
    if (failed != null) unawaited(read());
  }

  /// That the last read failed, once there is something [shown] from before it.
  Widget? staleNotice({required bool shown}) => error == null
      ? null
      : Notice(
          Icons.cloud_off_outlined,
          'Relay did not answer.',
          shown ? 'What you see may be out of date.' : '$error',
        );
}

/// Whether [error] is Relay's answer that it will not do this. Any other leaves
/// open whether it was done.
bool isRefusal(Object error) =>
    error is RelayApiException && const {400, 404, 409}.contains(error.status);

/// Whether a press can be meant for what is shown. In the first moment it was
/// still meant for what stood there before.
class JustCame {
  Object? _shown;
  Timer? _timer;

  /// Hears what is shown now. Null: nothing that a press can be meant for.
  void shows(Object? what) {
    if (what == _shown) return;
    _shown = what;
    _timer?.cancel();
    _timer = Timer(const Duration(milliseconds: 400), () {});
  }

  bool get counts => _shown != null && !_timer!.isActive;
  void dispose() => _timer?.cancel();
}

/// The top of a screen: its title, the way back, [actions] and Close.
class ScreenHead extends StatelessWidget {
  const ScreenHead(
    this.title, {
    super.key,
    this.onBack,
    this.actions = const [],
    this.focused = true,
  });
  final String title;
  final VoidCallback? onBack;
  final List<Widget> actions;

  /// Whether the keyboard begins here, and not at a field below.
  final bool focused;

  @override
  Widget build(BuildContext context) => Focus(
    autofocus: focused,
    skipTraversal: true,
    child: Padding(
      padding: const EdgeInsets.fromLTRB(22, 14, 14, 10),
      child: Row(
        spacing: 6,
        children: [
          if (onBack != null)
            IconButton(
              tooltip: 'Back',
              onPressed: onBack,
              icon: const Icon(Icons.arrow_back),
            ),
          Expanded(
            child: Text(
              title,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: Theme.of(context).textTheme.titleLarge,
            ),
          ),
          ...actions,
          IconButton(
            tooltip: 'Close',
            onPressed: () => Navigator.maybePop(context),
            icon: const Icon(Icons.close),
          ),
        ],
      ),
    ),
  );
}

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
/// this one; or only the [day].
String shortTime(String iso, {bool day = false}) {
  final time = DateTime.parse(iso).toLocal();
  final year = time.year == DateTime.now().year ? '' : ' ${time.year}';
  final date = '${time.day} ${_months[time.month - 1]}$year';
  return day ? date : '$date, ${clock(time).substring(0, 5)}';
}

/// The time of day to the second.
String clock(DateTime time) =>
    time.toLocal().toIso8601String().substring(11, 19);

String plural(int count, String one, [String? more]) =>
    '$count ${count == 1 ? one : more ?? '${one}s'}';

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

/// The state of a test case.
StateChip caseChip(String status, ColorScheme colors) => switch (status) {
  'candidate' => StateChip(
    Icons.new_releases_outlined,
    'New',
    color: colors.primary,
    fill: colors.primaryContainer,
  ),
  'deferred' => const StateChip(Icons.schedule, 'Decide later'),
  'preparing' => const StateChip(Icons.hourglass_empty, 'Being prepared'),
  'confirmed' => StateChip(
    Icons.check_circle,
    'Confirmed',
    color: colors.right,
  ),
  'dismissed' => const StateChip(Icons.block, 'Dismissed'),
  'withdrawn' => const StateChip(Icons.undo, 'Withdrawn'),
  _ => const StateChip(Icons.help_outline, 'In another state'),
};

/// The state of a comparison, unless it is done.
StateChip? comparisonChip(Json data, ColorScheme colors) =>
    data['permission']?['state'] == 'waiting'
    ? StateChip(
        Icons.lock_outline,
        'Waits for your permission',
        color: colors.late,
        fill: colors.lateFill,
      )
    : switch (data['status']) {
        'done' => null,
        'running' => const StateChip(Icons.hourglass_empty, 'Running'),
        'stopped' => const StateChip(Icons.stop_circle_outlined, 'Stopped'),
        _ => const StateChip(Icons.help_outline, 'In another state'),
      };

/// What was just done, above the next screen.
class DoneLine extends StatelessWidget {
  const DoneLine(this.text, {super.key});
  final String text;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Semantics(
      liveRegion: true,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(22, 0, 22, 10),
        child: Row(
          spacing: 8,
          children: [
            Icon(Icons.check_circle, size: 16, color: colors.right),
            Expanded(child: Text(text)),
          ],
        ),
      ),
    );
  }
}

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
/// It stands out as a warning or, when [good], calmly.
class Notice extends StatelessWidget {
  const Notice(
    this.icon,
    this.strong,
    this.text, {
    super.key,
    this.good = false,
    this.action,
  });
  final IconData icon;
  final String strong, text;
  final bool good;
  final Widget? action;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final tone = good ? colors.primary : colors.late;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
      decoration: BoxDecoration(
        color: good ? colors.primaryContainer : colors.lateFill,
        border: Border.all(color: tone),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Row(
        spacing: 10,
        children: [
          Icon(icon, size: 20, color: tone),
          Expanded(
            child: Text.rich(
              TextSpan(
                children: [
                  TextSpan(
                    text: '$strong ',
                    style: TextStyle(fontWeight: FontWeight.w600, color: tone),
                  ),
                  TextSpan(text: text),
                ],
              ),
            ),
          ),
          ?action,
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

/// What a part says while it is empty. A word between `**` is bold.
class EmptyPart extends StatelessWidget {
  const EmptyPart(this.icon, this.title, this.text, {super.key});
  final IconData icon;
  final String title, text;

  @override
  Widget build(BuildContext context) => Center(
    child: ConstrainedBox(
      constraints: const BoxConstraints(maxWidth: 470),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 30),
        child: Column(
          spacing: 10,
          children: [
            Icon(icon, size: 34, color: Theme.of(context).colorScheme.primary),
            Text(title, style: Theme.of(context).textTheme.titleMedium),
            Text.rich(
              TextSpan(
                children: [
                  for (final (index, words) in text.split('**').indexed)
                    TextSpan(
                      text: words,
                      style: index.isOdd
                          ? const TextStyle(fontWeight: FontWeight.w600)
                          : null,
                    ),
                ],
              ),
              textAlign: TextAlign.center,
            ),
          ],
        ),
      ),
    ),
  );
}

/// A frame around what belongs together.
class CaseCard extends StatelessWidget {
  const CaseCard({super.key, required this.children});
  final List<Widget> children;

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.all(12),
    decoration: BoxDecoration(
      border: Border.all(color: Theme.of(context).colorScheme.outline),
      borderRadius: BorderRadius.circular(10),
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 4,
      children: children,
    ),
  );
}

/// An icon, a [label] and what it is about in bold.
class IconLine extends StatelessWidget {
  const IconLine(this.icon, this.color, this.label, this.text, {super.key});
  final IconData icon;
  final Color? color;
  final String label, text;

  @override
  Widget build(BuildContext context) => Row(
    crossAxisAlignment: CrossAxisAlignment.start,
    spacing: 7,
    children: [
      Padding(
        padding: const EdgeInsets.only(top: 2),
        child: Icon(icon, size: 16, color: color),
      ),
      Expanded(
        child: Text.rich(
          TextSpan(
            children: [
              TextSpan(text: label),
              TextSpan(
                text: text,
                style: const TextStyle(fontWeight: FontWeight.w600),
              ),
            ],
          ),
        ),
      ),
    ],
  );
}

/// The project of a question.
class ProjectLine extends StatelessWidget {
  const ProjectLine(this.name, {super.key});
  final String name;

  @override
  Widget build(BuildContext context) => Row(
    spacing: 4,
    children: [
      const Icon(Icons.inventory_2_outlined, size: 13),
      Flexible(
        child: Text(
          name,
          style: Theme.of(context).textTheme.bodySmall,
          overflow: TextOverflow.ellipsis,
        ),
      ),
    ],
  );
}
