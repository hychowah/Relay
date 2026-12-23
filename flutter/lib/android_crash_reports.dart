// Android only. Reports Relay's own crashes: Android keeps a record of how
// the app ended (`ExitReasons.kt`), and the next start saves the new crashes
// as one bug report.
import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'relay_api.dart';

const _browserChannel = MethodChannel('app.relay/browser');

/// The time of the newest crash reported, in ms since 1970.
const _reportedKey = 'crashReportedAt';

// Android's `ApplicationExitInfo` reasons that end the app against the user's
// will. Those in the second list are routine while the app is out of sight.
const _crashes = {
  4: 'Relay crashed',
  5: 'Relay crashed in native code',
  6: 'Relay stopped responding',
  7: 'Relay failed to start',
};
const _kills = {
  // WebView sends signal 9 when a page's process was killed, usually for
  // memory, and nothing handled it.
  2: 'Relay was killed by a signal',
  3: 'Android closed Relay to free memory',
  9: 'Android closed Relay for using too much',
  12: 'Android closed Relay with a part it used',
};

/// `RunningAppProcessInfo.IMPORTANCE_VISIBLE`: the app was on screen.
const _visible = 200;

/// A page's process that ended this long before a crash, or less, may have
/// caused it. Android ends the others itself once Relay is gone.
const _beforeMs = 10000;

/// Android only. Saves one bug report of every crash since the last one
/// reported, each an `error` event with Android's reason, the memory in use
/// and the trace. A web page's process that crashed just before is an event
/// too; one killed for memory is not in Android's record of Relay.
/// [workspace] is the session last saved, with the tabs that were open. A
/// report that cannot be saved is tried again at the next start.
Future<void> reportCrashesOnAndroid(
  RelayApi api,
  SharedPreferences prefs, {
  required String deviceId,
  Json? workspace,
}) async {
  try {
    final ends = [
      for (final end
          in await _browserChannel.invokeListMethod<Map>('exitReasons', {
                'after': prefs.getInt(_reportedKey) ?? 0,
              }) ??
              const <Map>[])
        Map<String, Object?>.from(end),
    ]..sort((a, b) => _at(a).compareTo(_at(b)));
    final crashes = [
      for (final end in ends)
        if (end['app'] == true && _crash(end) != null) end,
    ];
    if (crashes.isEmpty) return;
    final events = [
      for (final end in ends)
        if (crashes.contains(end))
          _event(end, _crash(end)!)
        else if (end['app'] != true &&
            crashes.any((crash) => _precedes(end, crash)))
          _event(end, "A web page's process ended"),
    ];
    final last = events.lastWhere((event) => event['app'] == true);
    await api.saveBugReport({
      'description': [
        '${last['message']}',
        if (crashes.length > 1) '(${crashes.length} crashes since last report)',
      ].join(' '),
      'category': 'bug',
      'startedAt': events.first['at'],
      'endedAt': events.last['at'],
      'events': events,
      'client': {'deviceId': deviceId},
      'workspace': workspace,
    });
    await prefs.setInt(_reportedKey, _at(crashes.last));
  } catch (_) {
    // Offline, or no record to read: the next start asks again.
  }
}

int _at(Map<String, Object?> end) => end['at'] as int;

bool _precedes(Map<String, Object?> end, Map<String, Object?> crash) {
  final before = _at(crash) - _at(end);
  return before >= 0 && before <= _beforeMs;
}

String? _crash(Map<String, Object?> end) =>
    _crashes[end['reason']] ??
    ((end['importance'] as int) <= _visible ? _kills[end['reason']] : null);

Json _event(Map<String, Object?> end, String what) {
  final bytes = end.remove('trace') as Uint8List?;
  final native = end['reason'] == 5 && bytes != null
      ? _readTombstone(bytes)
      : null;
  final why = native?.message ?? end['description'];
  return {
    ...end,
    'type': 'error',
    'at': DateTime.fromMillisecondsSinceEpoch(
      _at(end),
      isUtc: true,
    ).toIso8601String(),
    'message': [what, ?why].join(': '),
    if (native != null) ...{
      'signal': native.signal,
      'thread': native.thread,
      'trace': native.frames,
    } else if (end['reason'] == 6 && bytes != null)
      'trace': const LineSplitter().convert(
        utf8.decode(bytes, allowMalformed: true),
      ),
  };
}

/// Why and where a native crash happened, from Android's record of it, a
/// `Tombstone` message (AOSP `debuggerd/proto/tombstone.proto`). The rest of
/// the record stays on the phone: it holds memory contents and log lines.
/// Null when [bytes] are not one.
({String? message, String? signal, String? thread, List<String> frames})?
_readTombstone(Uint8List bytes) {
  try {
    final tombstone = _fields(bytes);
    final crashed = tombstone[6]?.first;
    Map<int, List<Object>>? thread;
    for (final entry in tombstone[16] ?? const <Object>[]) {
      final fields = _fields(entry as Uint8List);
      if (fields[1]?.first == crashed) {
        thread = _fields(fields[2]!.first as Uint8List);
      }
    }
    final signal = tombstone[10]?.first as Uint8List?;
    return (
      message: _text(tombstone[14]) ?? _cause(tombstone[15]),
      signal: signal == null ? null : _text(_fields(signal)[2]),
      thread: _text(thread?[2]),
      frames: [
        for (final frame in (thread?[4] ?? const <Object>[]).take(40))
          _frame(_fields(frame as Uint8List)),
      ],
    );
  } catch (_) {
    return null;
  }
}

String? _cause(List<Object>? causes) =>
    causes == null ? null : _text(_fields(causes.first as Uint8List)[1]);

String _frame(Map<int, List<Object>> frame) => [
  ((frame[1]?.first ?? 0) as int).toRadixString(16).padLeft(8, '0'),
  _text(frame[6]) ?? '?',
  if (_text(frame[4]) case final name?) '$name+${frame[5]?.first ?? 0}',
].join(' ');

String? _text(List<Object>? values) => values == null
    ? null
    : utf8.decode(values.first as Uint8List, allowMalformed: true);

/// A protocol buffer message's values by field number: numbers as [int], and
/// texts and inner messages as bytes.
Map<int, List<Object>> _fields(Uint8List bytes) {
  final fields = <int, List<Object>>{};
  var at = 0;
  int number() {
    var value = 0;
    for (var shift = 0; ; shift += 7) {
      final byte = bytes[at++];
      value |= (byte & 0x7f) << shift;
      if (byte < 0x80) return value;
    }
  }

  Uint8List take(int length) => Uint8List.sublistView(bytes, at, at += length);

  while (at < bytes.length) {
    final key = number();
    final value = switch (key & 7) {
      0 => number(),
      1 => take(8),
      2 => take(number()),
      5 => take(4),
      _ => throw const FormatException('Not a protocol buffer.'),
    };
    fields.putIfAbsent(key >> 3, () => []).add(value);
  }
  return fields;
}
