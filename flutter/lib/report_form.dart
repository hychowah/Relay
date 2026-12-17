import 'dart:async';
import 'dart:convert';

import 'package:material_ui/material_ui.dart';
import 'package:uuid/uuid.dart';

import 'page_surface.dart';
import 'relay_api.dart';
import 'workspace.dart';

/// The operator-selected app supplies the form and its Start button. The host
/// saves first and returns exactly one report to the requesting frame.
/// Keep Start in the app so it can verify the user click. The dialog owns
/// the space allocated to the app and its own save and discard actions.
class ReportForm extends StatefulWidget {
  const ReportForm({
    super.key,
    required this.workspace,
    required this.appId,
    required this.saved,
    required this.save,
    required this.busy,
    required this.started,
  });
  final Workspace workspace;
  final String? appId;
  final bool saved;
  final Future<String> Function() save;
  final ValueChanged<bool> busy;
  final VoidCallback started;
  @override
  State<ReportForm> createState() => _ReportFormState();
}

class _ReportFormState extends State<ReportForm> {
  late final handler = widget.workspace.reportHandler!;
  final token = const Uuid().v4();
  PageSurface? page;
  String? error;
  String? pending;
  String? reportId;
  Timer? timeout;
  bool ready = false;

  @override
  void initState() {
    super.initState();
    unawaited(load());
  }

  Future<void> load() async {
    final w = widget.workspace;
    try {
      final view = await w.api.appView(handler.id, token);
      if (!mounted) return;
      if (view['reportHandler'] != true) {
        throw StateError('Report access is no longer enabled.');
      }
      final url = Uri.parse(view['url'] as String);
      page = w.pages(
        PageSpec(
          id: token,
          appId: handler.id,
          name: handler.name,
          sessionId: w.browserSessionId,
          relayOrigin: w.api.origin,
          appView: {
            ...view,
            'url': url
                .replace(
                  queryParameters: {...url.queryParameters, 'reportForm': '1'},
                )
                .toString(),
          },
        ),
        (_) => unawaited(changed()),
      );
      setState(() {});
      await page!.ready.timeout(const Duration(seconds: 20));
      if (!mounted) return;
      if (page!.context?['viewId'] != 'reportForm') {
        throw StateError('This app does not support report forms.');
      }
      ready = true;
      await page!.sendReport({'appId': widget.appId, 'saved': widget.saved});
    } catch (e) {
      if (mounted) setState(() => error = 'Could not open ${handler.name}. $e');
    }
  }

  Future<void> changed() async {
    final context = page?.context;
    if (!mounted ||
        !ready ||
        context?['viewId'] != 'reportForm' ||
        error != null) {
      return;
    }
    final state = context?['state'];
    if (state is! Json || state['requestId'] is! String) return;
    final request = state['requestId'] as String;
    final outcome = state['outcome'];
    final api = widget.workspace.api;
    Future<void> record(String outcome) => api.updateBugReport(reportId!, {
      'attempt': {
        'requestId': request,
        'appId': handler.id,
        'outcome': outcome,
        if (outcome == 'started') 'intent': state['intent'],
      },
    });
    if (outcome != null) {
      if (request != pending || reportId == null) return;
      pending = null;
      timeout?.cancel();
      try {
        await record(outcome as String);
        if (mounted && outcome == 'started') widget.started();
      } catch (e) {
        if (mounted) {
          setState(
            () => error =
                'Could not save the result. Check ${handler.name} before trying again. $e',
          );
        }
      } finally {
        if (mounted) widget.busy(false);
      }
      return;
    }
    if (pending != null) return;
    pending = request;
    widget.busy(true);
    try {
      reportId = await widget.save();
      if (!mounted) return;
      final id = reportId!;
      final report = await api.bugReport(id)
        ..remove('attempts');
      // Older recordings may include requests for other reports.
      (report['events'] as List).removeWhere(
        (event) =>
            event is Json &&
            event['type'] == 'request' &&
            '${event['path']}'.startsWith('/api/bug-reports'),
      );
      final picture = report['screenshot'] == null
          ? null
          : await api.bugReportScreenshot(id);
      if (!mounted) return;
      await record('unknown');
      if (!mounted) return;
      timeout = Timer(const Duration(minutes: 2), () {
        if (!mounted) return;
        widget.busy(false);
        setState(
          () => error =
              'Start unconfirmed. Check ${handler.name} before trying again.',
        );
      });
      await page!.sendReport({
        'requestId': request,
        'id': id,
        'category': report['category'] ?? 'bug',
        'description': report['description'],
        'files': [
          {
            'filename': '$id.json',
            'mimeType': 'application/json',
            'content': base64Encode(utf8.encode(jsonEncode(report))),
          },
          if (picture != null)
            {
              'filename': '$id.png',
              'mimeType': 'image/png',
              'content': base64Encode(picture),
            },
        ],
      });
    } catch (e) {
      timeout?.cancel();
      pending = null;
      if (!mounted) return;
      widget.busy(false);
      setState(() => error = 'Could not send the report. $e');
    }
  }

  @override
  void dispose() {
    timeout?.cancel();
    page?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => error != null
      ? Text(error!)
      : page?.widget ?? const Center(child: CircularProgressIndicator());
}
