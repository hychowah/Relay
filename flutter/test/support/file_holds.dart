import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

/// Waits up to a second for [file] to hold [bytes], or with none to be gone.
Future<void> holds(File file, [List<int>? bytes]) async {
  List<int>? now() => file.existsSync() ? file.readAsBytesSync() : null;
  for (var i = 0; i < 100 && !_same(now(), bytes); i++) {
    await Future<void>.delayed(const Duration(milliseconds: 10));
  }
  expect(now(), bytes);
}

bool _same(List<int>? a, List<int>? b) =>
    a == null ? b == null : b != null && a.join(',') == b.join(',');
