import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:material_ui/material_ui.dart';

import 'pages/pages.dart';
import 'report_description.dart';
import 'report_form.dart';
import 'report_pictures.dart';
import 'report_start_notes.dart';
import 'relay_api.dart';
import 'workspace.dart';
import 'workspace_style.dart';

/// What a report is for, as the service saves it, with its label and icon.
/// Reports saved before categories existed are bugs.
const reportCategories = {
  'bug': ('Bug', Icons.bug_report_outlined),
  'request': ('Request', Icons.lightbulb_outline),
};

String reportCategory(Json item) =>
    reportCategories.containsKey(item['category'])
    ? item['category'] as String
    : 'bug';

/// Stops [w]'s recorder and saves what it holds on the server; returns the
/// report's id and file.
Future<({String id, String file})> saveBugReport(
  Workspace w,
  String description, {
  String category = 'bug',
  Uint8List? screenshot,
  Json client = const {},
}) async {
  w.recorder.stop();
  final saved = await w.api.saveBugReport({
    'description': description,
    'category': category,
    ...w.recorder.report,
    'client': {
      ...client,
      'deviceId': w.deviceId,
      'windowId': w.windowId,
      'provider': w.provider,
    },
    'workspace': w.session(),
    'adBlock': adBlockReport([
      for (final tab in w.tabs) tab.loadedPage?.browser?.blocking,
    ]),
    if (screenshot != null) 'screenshot': base64Encode(screenshot),
  });
  return (id: saved['id'] as String, file: saved['file'] as String);
}

/// Lists the reports saved on the service, all or one category, and shows one
/// report's description, screenshot and recorded events. Each report can be
/// marked solved or open again, moved to another category, or deleted.
class BugReportsDialog extends StatefulWidget {
  const BugReportsDialog({super.key, required this.api, this.workspace});
  final Workspace? workspace;
  final RelayApi api;
  @override
  State<BugReportsDialog> createState() => _BugReportsDialogState();
}

class _BugReportsDialogState extends State<BugReportsDialog> {
  ColorScheme get colors => Theme.of(context).colorScheme;
  List<Json> reports = [];
  // The category the list shows; null shows every report.
  String? category;
  Json? report;
  Uint8List? screenshot;
  bool loading = true;
  String? error;

  @override
  void initState() {
    super.initState();
    unawaited(load());
  }

  Future<void> _run(Future<void> Function() task) async {
    setState(() {
      loading = true;
      error = null;
    });
    try {
      await task();
    } catch (e) {
      error = e.toString();
    }
    if (mounted) setState(() => loading = false);
  }

  Future<void> load() => _run(() async {
    reports = await widget.api.bugReports();
  });

  Future<void> open(Json item) => _run(() async {
    final id = item['id'] as String;
    final opened = await widget.api.bugReport(id);
    Uint8List? picture;
    if (opened['screenshot'] is String || item['screenshot'] == true) {
      try {
        picture = await widget.api.bugReportScreenshot(id);
      } catch (_) {
        /* The events are still readable without the picture. */
      }
    }
    report = opened;
    screenshot = picture;
  });

  static bool solved(Json item) => item['status'] == 'solved';

  Future<void> toggleSolved(Json item) => _run(() async {
    final id = item['id'];
    final status = solved(item) ? 'open' : 'solved';
    await widget.api.updateBugReport(id as String, {'status': status});
    for (final shown in [...reports, ?report]) {
      if (shown['id'] == id) shown['status'] = status;
    }
  });

  Future<void> move(Json item, String to) => _run(() async {
    final id = item['id'];
    await widget.api.updateBugReport(id as String, {'category': to});
    for (final shown in [...reports, ?report]) {
      if (shown['id'] == id) shown['category'] = to;
    }
  });

  Future<void> delete(Json item) async {
    await _run(() async {
      final id = item['id'];
      await widget.api.deleteBugReport(id as String);
      reports.removeWhere((shown) => shown['id'] == id);
      if (report?['id'] == id) {
        report = null;
        screenshot = null;
      }
    });
  }

  Widget _solvedButton(Json item) => IconButton(
    tooltip: solved(item) ? 'Mark open' : 'Mark solved',
    onPressed: loading ? null : () => toggleSolved(item),
    icon: solved(item)
        ? const Icon(Icons.check_circle, color: Colors.green)
        : Icon(Icons.radio_button_unchecked, color: colors.onSurfaceVariant),
  );

  Widget _deleteButton(Json item) => ConfirmDeleteButton(
    tooltip: 'Delete report',
    label: 'Delete',
    onConfirmed: loading ? null : () => delete(item),
  );

  Widget _categoryButton(Json item) {
    final (label, icon) = reportCategories[reportCategory(item)]!;
    return PopupMenuButton<String>(
      tooltip: 'Change category',
      enabled: !loading,
      onSelected: (to) => move(item, to),
      itemBuilder: (_) => [
        for (final MapEntry(:key, value: (label, _))
            in reportCategories.entries)
          CheckedPopupMenuItem(
            value: key,
            checked: key == reportCategory(item),
            child: Text(label),
          ),
      ],
      child: Chip(avatar: Icon(icon, size: 16), label: Text(label)),
    );
  }

  Widget _categoryFilter() {
    Widget choice(String? key, String label, IconData? icon) {
      final count = key == null
          ? reports.length
          : reports.where((item) => reportCategory(item) == key).length;
      return ChoiceChip(
        avatar: icon == null ? null : Icon(icon, size: 16),
        label: Text('$label ($count)'),
        selected: category == key,
        onSelected: (_) => setState(() => category = key),
      );
    }

    return Wrap(
      spacing: 8,
      runSpacing: 6,
      children: [
        choice(null, 'All', null),
        for (final MapEntry(:key, value: (label, icon))
            in reportCategories.entries)
          choice(key, label, icon),
      ],
    );
  }

  List<Json> get _shown => category == null
      ? reports
      : reports.where((item) => reportCategory(item) == category).toList();

  static String _time(Object? iso) {
    final time = DateTime.tryParse('${iso ?? ''}')?.toLocal();
    if (time == null) return '';
    String two(int value) => value.toString().padLeft(2, '0');
    return '${time.year}-${two(time.month)}-${two(time.day)} '
        '${two(time.hour)}:${two(time.minute)}:${two(time.second)}';
  }

  static String summary(Json event) {
    final command = event['command'] as Json?;
    return switch (event['type']) {
      'focus' => 'Focus · ${event['phase']} · ${event['appId'] ?? 'No app'}',
      'action' || 'screen' => [
        event['name'],
        event['tab'] ??
            event['appId'] ??
            event['text'] ??
            event['address'] ??
            event['item'],
      ].nonNulls.join(' · '),
      'request' =>
        '${event['method']} ${event['path']} → '
            '${event['status'] ?? event['failure'] ?? '?'} (${event['ms']} ms)',
      'error' => '${event['message']}',
      'picture' => 'Picture · ${event['tab']}',
      'page' when event['kind'] == 'app activity' => [
        event['appId'],
        event['name'],
        event['phase'],
        event['target'],
        event['code'],
      ].nonNulls.join(' · '),
      // How far a page's load got (see page_load_trace.dart).
      'page' when '${event['kind']}'.startsWith('load ') => [
        'Page ${event['kind']}',
        event['url'],
        if (event['afterMs'] != null) '${event['afterMs']} ms',
      ].join(' · '),
      // What a Browser page saw (see assets/page_trace.js).
      'page' => [
        'Page ${event['kind']}',
        event['target'],
        if (event['x'] != null) '(${event['x']}, ${event['y']})',
      ].nonNulls.join(' · '),
      'agent view command' =>
        'Agent ${command?['kind']} in ${command?['appId'] ?? command?['source']?['appId']}',
      _ => '${event['type']}',
    };
  }

  static String _pretty(Object? value) =>
      const JsonEncoder.withIndent('  ').convert(value);

  // The window picture is too small to read inside the report.
  void _showScreenshot(Uint8List picture) => showDialog<void>(
    context: context,
    builder: (context) => Dialog.fullscreen(
      child: Stack(
        children: [
          Positioned.fill(
            child: InteractiveViewer(
              maxScale: 4,
              child: Center(child: Image.memory(picture)),
            ),
          ),
          Positioned(
            top: 8,
            right: 8,
            child: IconButton.filledTonal(
              tooltip: 'Close',
              icon: const Icon(Icons.close),
              onPressed: () => Navigator.pop(context),
            ),
          ),
        ],
      ),
    ),
  );

  Widget _details(String title, Object? value) => ExpansionTile(
    title: Text(title),
    tilePadding: EdgeInsets.zero,
    childrenPadding: const EdgeInsets.only(bottom: 12),
    expandedAlignment: Alignment.centerLeft,
    children: [
      SelectableText(
        _pretty(value),
        style: const TextStyle(fontFamily: 'Menlo', fontSize: 11),
      ),
    ],
  );

  Widget _event(Json event, DateTime? start) {
    final at = DateTime.tryParse('${event['at']}');
    final offset = start == null || at == null
        ? ''
        : '+${(at.difference(start).inMilliseconds / 1000).toStringAsFixed(1)}s';
    final (icon, color) = switch (event['type']) {
      'focus' => (Icons.tab, colors.primary),
      'action' => (Icons.touch_app_outlined, colors.primary),
      'request' =>
        (event['status'] ?? 500) >= 400 || event['failure'] != null
            ? (Icons.swap_vert, Colors.red)
            : (Icons.swap_vert, colors.onSurfaceVariant),
      'error' => (Icons.error_outline, Colors.red),
      'page' || 'screen' => (Icons.web_outlined, colors.onSurfaceVariant),
      'picture' => (Icons.image_outlined, colors.primary),
      _ => (Icons.smart_toy_outlined, colors.onSurface),
    };
    return ExpansionTile(
      dense: true,
      tilePadding: EdgeInsets.zero,
      leading: Icon(icon, size: 17, color: color),
      title: Text(summary(event), maxLines: 2, overflow: TextOverflow.ellipsis),
      subtitle: Text(offset),
      expandedAlignment: Alignment.centerLeft,
      childrenPadding: const EdgeInsets.only(left: 40, bottom: 10),
      children: [
        if (event['picture'] case final int number)
          ReportPicture(
            load: () => widget.api.bugReportPicture(report!['id'], number),
            open: _showScreenshot,
          ),
        SelectableText(
          _pretty(event),
          style: const TextStyle(fontFamily: 'Menlo', fontSize: 11),
        ),
      ],
    );
  }

  Future<void> startSession(Json item) async {
    await showReportDialog(
      context,
      (_) => ReportDialog(workspace: widget.workspace!, report: item),
    );
    if (mounted) await open(item);
  }

  Future<void> reopen(Json attempt) async {
    await _run(() async {
      await widget.workspace!.openView(attempt['appId'], attempt['intent']);
      if (mounted) Navigator.pop(context);
    });
  }

  Widget _report(Json report) {
    final events = ((report['events'] as List?) ?? []).cast<Json>();
    final start = DateTime.tryParse('${report['startedAt']}');
    final client = (report['client'] as Json?) ?? {};
    final header = <Widget>[
      SelectableText(
        report['description'] as String? ?? '',
        style: Theme.of(context).textTheme.titleMedium,
      ),
      const SizedBox(height: 6),
      Wrap(
        spacing: 12,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          _categoryButton(report),
          if (widget.workspace?.reportHandler != null)
            OutlinedButton.icon(
              onPressed: loading ? null : () => startSession(report),
              icon: const Icon(Icons.add),
              label: const Text('Start session'),
            ),
          if (report['stoppedAppId'] case final String app)
            Text('At stop · $app'),
        ],
      ),
      for (final attempt
          in ((report['attempts'] as List?) ?? []).cast<Json>().reversed)
        ListTile(
          dense: true,
          contentPadding: EdgeInsets.zero,
          title: Text(switch (attempt['outcome']) {
            'started' => 'Session started',
            'failed' => 'Session did not start',
            _ => 'Start unconfirmed · Check the app before retrying',
          }),
          subtitle: Text(_time(attempt['at'])),
          trailing: attempt['intent'] == null || widget.workspace == null
              ? null
              : TextButton(
                  onPressed: loading ? null : () => reopen(attempt),
                  child: const Text('Open session'),
                ),
        ),
      const SizedBox(height: 6),
      SelectableText(
        '${solved(report) ? 'Solved' : 'Open'} · '
        'File bug-reports/${report['id']}.json\n'
        '${report['background'] == true ? 'Kept in the background' : 'Recorded'} ${_time(report['startedAt'])} to ${_time(report['endedAt'])}'
        '${client['app'] == null ? '' : ' · ${client['app']}'}\n'
        'Model ${client['provider']?['mode'] ?? '?'} ${client['provider']?['model'] ?? ''}'
        '${(report['droppedEvents'] ?? 0) > 0 ? '\nOldest ${report['droppedEvents']} events were dropped.' : ''}'
        '${(report['refusedPageNotes'] ?? 0) > 0 ? '\n${report['refusedPageNotes']} page notes were refused.' : ''}',
        style: TextStyle(color: colors.onSurfaceVariant, fontSize: 12),
      ),
      if (screenshot != null)
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 12),
          child: Align(
            alignment: Alignment.centerLeft,
            child: Tooltip(
              message: 'Open the screenshot full size',
              child: InkWell(
                onTap: () => _showScreenshot(screenshot!),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxHeight: 360),
                  child: Image.memory(screenshot!),
                ),
              ),
            ),
          ),
        ),
      _details('Workspace when saved', report['workspace']),
      if (report['adBlock'] case final List blocked when blocked.isNotEmpty)
        _details('Loads the ad blocker refused', blocked),
      _details('Server conversation record', report['serverConversation']),
      Padding(
        padding: const EdgeInsets.only(top: 8),
        child: Text(
          'Events (${events.length})',
          style: Theme.of(context).textTheme.titleSmall,
        ),
      ),
    ];
    return ListView.builder(
      itemCount: header.length + events.length,
      itemBuilder: (context, index) => index < header.length
          ? header[index]
          : _event(events[index - header.length], start),
    );
  }

  Widget _list() {
    final shown = _shown;
    return shown.isEmpty && !loading
        ? Center(
            child: Text(
              reports.isEmpty
                  ? 'No reports saved yet'
                  : 'No reports in this category',
            ),
          )
        : ListView.builder(
            itemCount: shown.length,
            itemBuilder: (context, index) {
              final item = shown[index];
              final description = item['description'] as String? ?? '';
              return ListTile(
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(8),
                ),
                leading: _solvedButton(item),
                title: Text(
                  description.isEmpty ? 'No description' : description,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: solved(item)
                      ? TextStyle(color: colors.onSurfaceVariant)
                      : null,
                ),
                subtitle: Text(
                  '${reportCategories[reportCategory(item)]!.$1} · '
                  '${solved(item) ? 'Solved' : 'Open'} · '
                  '${_time(item['savedAt'])} · ${item['events']} events',
                ),
                trailing: _deleteButton(item),
                onTap: loading ? null : () => open(item),
              );
            },
          );
  }

  @override
  Widget build(BuildContext context) => Dialog(
    child: SizedBox(
      width: 760,
      height: MediaQuery.sizeOf(context).height * .85,
      child: Padding(
        padding: const EdgeInsets.all(22),
        child: Column(
          spacing: 12,
          children: [
            Row(
              children: [
                if (report != null)
                  IconButton(
                    tooltip: 'All reports',
                    onPressed: () => setState(() {
                      report = null;
                      screenshot = null;
                    }),
                    icon: const Icon(Icons.arrow_back),
                  ),
                Expanded(
                  child: Text(
                    report == null ? 'Reports' : 'Report',
                    style: Theme.of(context).textTheme.titleLarge,
                  ),
                ),
                if (report == null && _shown.isNotEmpty)
                  Text(
                    '${_shown.where((item) => !solved(item)).length} open · '
                    '${_shown.where(solved).length} solved',
                    style: TextStyle(color: colors.onSurfaceVariant),
                  ),
                if (report != null) ...[
                  _solvedButton(report!),
                  _deleteButton(report!),
                ],
                if (report == null)
                  IconButton(
                    tooltip: 'Refresh',
                    onPressed: loading ? null : load,
                    icon: const Icon(Icons.refresh),
                  ),
                IconButton(
                  tooltip: 'Close reports',
                  onPressed: () => Navigator.pop(context),
                  icon: const Icon(Icons.close),
                ),
              ],
            ),
            if (error != null)
              Row(
                children: [
                  Expanded(
                    child: Text(
                      error!,
                      style: TextStyle(
                        color: Theme.of(context).colorScheme.error,
                      ),
                    ),
                  ),
                  TextButton(onPressed: load, child: const Text('Retry')),
                ],
              ),
            if (report == null && reports.isNotEmpty) _categoryFilter(),
            if (loading) const LinearProgressIndicator(),
            Expanded(child: report == null ? _list() : _report(report!)),
          ],
        ),
      ),
    ),
  );
}

/// Shows a [ReportDialog]; true after Discard, false after Save only.
Future<bool?> showReportDialog(BuildContext context, WidgetBuilder builder) {
  final navigator = Navigator.of(context, rootNavigator: true);
  return navigator.push(
    _ReportDialogRoute(
      context: context,
      builder: builder,
      themes: InheritedTheme.capture(from: context, to: navigator.context),
      barrierColor: _ReportDialogRoute.coversPages
          ? Color.alphaBlend(
              Colors.black54,
              Theme.of(context).colorScheme.surface,
            )
          : Colors.black54,
    ),
  );
}

/// The dialog's form is a native page above the shown tab's. With two native
/// pages, Flutter on Android cuts the upper one's whole rectangle out of what
/// it drew between them, even the part that is scrolled out of view, so the
/// tab showed through the dialog. There the dialog covers the window: what is
/// under it stays loaded but is not drawn.
class _ReportDialogRoute extends DialogRoute<bool> {
  _ReportDialogRoute({
    required super.context,
    required super.builder,
    super.themes,
    super.barrierColor,
  }) : super(traversalEdgeBehavior: TraversalEdgeBehavior.closedLoop);

  static bool get coversPages =>
      defaultTargetPlatform == TargetPlatform.android;

  @override
  bool get opaque => coversPages;

  // A fade out would draw the tab again while the form is still there.
  @override
  Duration get reverseTransitionDuration =>
      coversPages ? Duration.zero : super.reverseTransitionDuration;
}

/// New reports and later attempts share one form. A failed launch leaves the
/// saved description locked so another attempt sends the same evidence.
class ReportDialog extends StatefulWidget {
  const ReportDialog({
    super.key,
    required this.workspace,
    this.save,
    this.hasScreenshot = false,
    this.report,
  });
  final Workspace workspace;
  final Future<String> Function(String, String)? save;
  final Json? report;
  final bool hasScreenshot;
  @override
  State<ReportDialog> createState() => _ReportDialogState();
}

class _ReportDialogState extends State<ReportDialog> {
  late String category = reportCategory(widget.report ?? {});
  String description = '';
  bool busy = false, savingOnly = false;
  late String? id = widget.report?['id'] as String?;
  late final notes = ReportStartNotes(widget.workspace, reportId: id);
  Future<String> save() async {
    if (id != null) return id!;
    final saved = await widget.save!(category, description.trim());
    notes.saved(saved);
    if (mounted) setState(() => id = saved);
    return saved;
  }

  Future<void> saveOnly() async {
    if (busy) return;
    notes.add('save only pressed');
    setState(() {
      busy = true;
      savingOnly = true;
    });
    try {
      await save();
      if (mounted) Navigator.pop(context, false);
    } catch (e) {
      notes.failed('Could not save the report.', e);
      if (!mounted) return;
      widget.workspace.error = e.toString();
      widget.workspace.changed();
      Navigator.pop(context);
    }
  }

  Widget editor(String? source) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final enabled = !busy && id == null;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Wrap(
          alignment: WrapAlignment.spaceBetween,
          crossAxisAlignment: WrapCrossAlignment.center,
          spacing: 10,
          runSpacing: 4,
          children: [
            SegmentedButton<String>(
              showSelectedIcon: false,
              style: SegmentedButton.styleFrom(
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(9),
                ),
                padding: const EdgeInsets.symmetric(horizontal: 12),
                backgroundColor: colors.surfaceContainerHighest,
                selectedBackgroundColor: colors.primaryContainer,
                selectedForegroundColor: colors.primary,
              ),
              segments: [
                for (final MapEntry(:key, value: (label, icon))
                    in reportCategories.entries)
                  ButtonSegment(
                    value: key,
                    icon: Icon(icon, size: 17),
                    label: Text(label),
                  ),
              ],
              selected: {category},
              onSelectionChanged: enabled
                  ? (value) => setState(() => category = value.single)
                  : null,
            ),
            if (source != null)
              Text('Recorded in $source', style: theme.textTheme.bodySmall),
          ],
        ),
        const SizedBox(height: 12),
        ReportDescription(
          request: category == 'request',
          eventCount: widget.workspace.recorder.events.length,
          pictures: widget.workspace.recorder.pictures,
          background: widget.workspace.recorder.background,
          hasScreenshot: widget.hasScreenshot,
          hasConversation:
              widget.workspace.recorder.stoppedConversationId != null,
          onChanged: enabled ? (value) => description = value : null,
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final w = widget.workspace;
    final handler = w.reportHandler;
    final existing = widget.report;
    final appId = existing == null
        ? w.recorder.stoppedAppId
        : existing['stoppedAppId'] as String?;
    final source =
        w.apps.where((app) => app.id == appId).firstOrNull?.name ?? appId;
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final size = MediaQuery.sizeOf(context);
    final pad = size.width < 600 ? 16.0 : 25.0;
    final shape = theme.dialogTheme.shape! as OutlinedBorder;
    return PopScope(
      canPop: !busy,
      // A dialog paints its outline over its contents, which on macOS takes every
      // click from a web view inside it, so this one paints it under them.
      child: Dialog(
        insetPadding: const EdgeInsets.all(10),
        constraints: const BoxConstraints(maxWidth: 610),
        shape: shape.copyWith(side: BorderSide.none),
        child: DecoratedBox(
          decoration: ShapeDecoration(shape: shape),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: EdgeInsets.fromLTRB(pad, 12, pad - 6, 10),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        existing == null ? 'Save report' : 'Start session',
                        style: theme.textTheme.titleLarge,
                      ),
                    ),
                    IconButton(
                      tooltip: 'Close',
                      onPressed: busy ? null : () => Navigator.pop(context),
                      icon: const Icon(Icons.close),
                    ),
                  ],
                ),
              ),
              Flexible(
                child: SingleChildScrollView(
                  padding: EdgeInsets.fromLTRB(pad, 0, pad, 12),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      if (existing == null)
                        editor(source)
                      else
                        Text(existing['description'] as String),
                      if (id != null)
                        Text('Saved · $id', style: theme.textTheme.bodySmall),
                      if (handler != null && !savingOnly) ...[
                        const SizedBox(height: 18),
                        Row(
                          spacing: 8,
                          children: [
                            Icon(
                              Icons.terminal,
                              color: colors.primary,
                              size: 20,
                            ),
                            Expanded(
                              child: Text(
                                handler.name,
                                style: theme.textTheme.titleMedium,
                              ),
                            ),
                            if (id == null)
                              Text(
                                'Optional',
                                style: theme.textTheme.bodySmall,
                              ),
                          ],
                        ),
                        const SizedBox(height: 10),
                        SizedBox(
                          key: ValueKey(handler.id),
                          height: (size.height - 385).clamp(260.0, 370.0),
                          child: ReportForm(
                            workspace: w,
                            notes: notes,
                            saved: existing != null,
                            appId: appId,
                            save: () async {
                              if (savingOnly) {
                                throw StateError('Saving without sending.');
                              }
                              return save();
                            },
                            busy: (value) => setState(() => busy = value),
                            started: () {
                              ScaffoldMessenger.of(context).showSnackBar(
                                const SnackBar(
                                  content: Text(
                                    'Session started. Open it in Reports.',
                                  ),
                                ),
                              );
                              Navigator.pop(context);
                            },
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ),
              if (busy) const LinearProgressIndicator(),
              if (id == null) ...[
                const Divider(),
                Padding(
                  padding: EdgeInsets.symmetric(horizontal: pad, vertical: 12),
                  child: Wrap(
                    alignment: WrapAlignment.spaceBetween,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      TextButton.icon(
                        style: TextButton.styleFrom(
                          foregroundColor: colors.error,
                        ),
                        onPressed: busy
                            ? null
                            : () => Navigator.pop(context, true),
                        icon: const Icon(Icons.delete_outline, size: 17),
                        label: const Text('Discard'),
                      ),
                      (handler == null ? FilledButton.new : OutlinedButton.new)(
                        onPressed: busy ? null : saveOnly,
                        child: Text(
                          handler == null ? 'Save on server' : 'Save only',
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
