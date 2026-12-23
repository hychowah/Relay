import 'dart:async';
import 'dart:io';

/// Flutter runs every test file here through this. On WSL a file fails unless
/// `tools/test-flutter` started it: a bare `flutter test` runs outside the
/// machine's shared test limits and can stall WSL.
Future<void> testExecutable(FutureOr<void> Function() testMain) async {
  if (Platform.isLinux &&
      _read('/proc/version').toLowerCase().contains('microsoft') &&
      !_read('/proc/self/cgroup').contains('/tests.slice/')) {
    throw 'On WSL, run Flutter tests with tools/test-flutter, not flutter test.';
  }
  await testMain();
}

String _read(String path) => File(path).readAsStringSync();
