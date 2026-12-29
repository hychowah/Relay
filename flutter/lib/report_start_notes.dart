import 'dart:async';

import 'package:uuid/uuid.dart';

import 'relay_api.dart';
import 'workspace.dart';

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

  void add(String step, {String? outcome, String? error}) {
    if (_appId == null) return;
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

  /// [said] is Relay's sentence for what failed; the form shows it, Save only
  /// shows just the error. Of [error] only its kind is kept, since its text can
  /// quote an address or a reply. A StateError keeps its message, which must be
  /// a fixed sentence of Relay's own.
  void failed(String said, [Object? error]) => add(
    'error',
    error: switch (error) {
      null => said,
      // RelayApi's own status for no answer in time.
      TimeoutException() ||
      RelayApiException(status: 408) => '$said Timed out.',
      RelayApiException(:final status) => '$said Relay answered $status.',
      StateError(:final message) => '$said $message',
      _ => '$said ${error.runtimeType}',
    },
  );
}
