import 'dart:async';

import 'package:uuid/uuid.dart';

import 'relay_api.dart';
import 'workspace.dart';

/// Why Relay itself stopped a start, in a fixed sentence: the only kind of
/// error whose own words a note keeps.
class ReportStartError extends StateError {
  ReportStartError(super.message);
}

/// Notes the steps of starting a session from one opened report dialog, so
/// that a failed start can be read afterwards on the server. A note never
/// delays or fails the start. It holds identifiers and outcomes only: never a
/// description, a report's contents, an address or a token.
class ReportStartNotes {
  ReportStartNotes(Workspace workspace, {this.reportId})
    : _api = workspace.api,
      _appId = workspace.reportHandler?.id;
  final RelayApi _api;

  // Without an app that starts sessions there is no start to note.
  final String? _appId;

  // Groups one dialog's notes. Never the form's token, which is a credential.
  final _dialog = const Uuid().v4();

  /// Null until the report is saved.
  String? reportId;

  /// The form's latest start; null before one.
  String? requestId;

  void add(String step) => _note(step);

  void _note(String step, {String? outcome, String? error}) {
    if (_appId == null) return;
    // The server keeps only the fields it knows: `startFields` in
    // server/bug-reports.ts.
    _api.noteReportStart({
      'at': DateTime.now().toUtc().toIso8601String(),
      'dialog': _dialog,
      'appId': _appId,
      'step': step,
      'reportId': ?reportId,
      'requestId': ?requestId,
      'outcome': ?outcome,
      'error': ?error,
    });
  }

  void saved(String id) {
    reportId = id;
    add('report saved');
  }

  /// [outcome] comes from the app's page, so anything but the protocol's three
  /// words is left out: it could quote the report.
  void answered(Object? outcome) => _note(
    'outcome received',
    outcome: switch (outcome) {
      'started' || 'failed' || 'unknown' => outcome as String,
      _ => 'invalid',
    },
  );

  /// [said] is Relay's sentence for what failed; the form shows it, Save only
  /// shows just the error. Of [error] only its kind is kept, since its text can
  /// quote an address or a reply.
  void failed(String said, [Object? error]) => _note(
    'error',
    error: switch (error) {
      null => said,
      // RelayApi's own status for no answer in time.
      TimeoutException() ||
      RelayApiException(status: 408) => '$said Timed out.',
      RelayApiException(:final status) => '$said Relay answered $status.',
      ReportStartError(:final message) => '$said $message',
      _ => '$said ${error.runtimeType}',
    },
  );
}
