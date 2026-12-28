// Desktop only. How the screens of Test cases read again and send, one change at
// a time.
import 'dart:async';

import 'package:material_ui/material_ui.dart';

import '../relay_api.dart';
import 'test_case_parts.dart';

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
