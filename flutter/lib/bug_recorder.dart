import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';

import 'relay_records.dart';

/// Development recording of user actions, server exchanges and errors, saved
/// on the server as a report: a bug or a request.
class BugRecorder extends ChangeNotifier {
  static const maxEvents = 2000, maxText = 4000;

  /// The most notes web pages may hold in one recording, so that a page
  /// cannot push Relay's own events out. Past it the oldest page note goes,
  /// counted in [dropped]: the newest tell most about the bug being shown.
  static const maxPageNotes = 1000;
  int _pageNotes = 0;

  /// The most page pictures a report holds, each some tens of KB.
  static const maxPictures = 20;
  final _pictures = <int, Uint8List>{};
  // Each tab's latest picture, while the report holds it.
  final _lastPicture = <String, Uint8List>{};
  int _pictured = 0;

  /// Hears each event as it is recorded.
  void Function(Json event)? onEvent;

  /// Invalid Browser trace and app activity notes, counted apart from the
  /// events let go in [dropped].
  int refusedPageNotes = 0;
  final events = <Json>[];
  final _lastReply = <String, String>{};
  DateTime? startedAt, endedAt;
  bool recording = false;
  bool _recordKeys = false;

  /// Whether the user is still showing the problem, not yet describing it.
  bool get reproducing => recording && _recordKeys;
  int dropped = 0;

  String? stoppedAppId;
  String? stoppedConversationId;
  (String?, String?)? _focus;
  void focus(String? appId, String? tabId, {String phase = 'changed'}) {
    if (!recording ||
        !_recordKeys ||
        (phase == 'changed' && (tabId, appId) == _focus)) {
      return;
    }
    _focus = (tabId, appId);
    add('focus', {'phase': phase, 'appId': appId, 'tabId': tabId});
  }

  void start() {
    stoppedAppId = null;
    stoppedConversationId = null;
    _focus = (null, null);
    events.clear();
    _lastReply.clear();
    dropped = 0;
    _pageNotes = 0;
    _pictures.clear();
    _lastPicture.clear();
    _pictured = 0;
    refusedPageNotes = 0;
    startedAt = DateTime.now().toUtc();
    endedAt = null;
    _record(true);
  }

  void stop() {
    endedAt = DateTime.now().toUtc();
    _record(false);
  }

  /// Continues a stopped recording, for example after its save failed.
  void resume() => _record(true);

  void _record(bool on) {
    recording = on;
    _recordKeys = on;
    HardwareKeyboard.instance.removeHandler(_key);
    if (on) HardwareKeyboard.instance.addHandler(_key);
    notifyListeners();
  }

  /// Marks where the reproduction ended. The recording goes on while the
  /// user describes the bug, but the keys typed for that are not noted;
  /// [resume] notes them again.
  void stopPressed({String? appId, String? tabId, String? conversationId}) {
    stoppedAppId = appId;
    stoppedConversationId = conversationId;
    focus(appId, tabId, phase: 'stop');
    action('stop pressed');
    _recordKeys = false;
    HardwareKeyboard.instance.removeHandler(_key);
  }

  static final _modifiers = {
    ...LogicalKeyboardKey.expandSynonyms({
      LogicalKeyboardKey.control,
      LogicalKeyboardKey.shift,
      LogicalKeyboardKey.alt,
      LogicalKeyboardKey.meta,
    }),
    LogicalKeyboardKey.altGraph,
    LogicalKeyboardKey.capsLock,
    LogicalKeyboardKey.fn,
  };

  /// Notes each key Relay gets by name with the modifier keys held, such as
  /// "Ctrl+Shift+F", so typed text can be read back from a report; not while
  /// the focus is in a field that hides its text, such as an API key's.
  bool _key(KeyEvent event) {
    if (event is! KeyDownEvent || _modifiers.contains(event.logicalKey)) {
      return false;
    }
    final keys = HardwareKeyboard.instance;
    final label = event.logicalKey.keyLabel;
    _noteKey(
      [
        if (keys.isControlPressed) 'Ctrl',
        if (keys.isAltPressed) 'Alt',
        if (keys.isMetaPressed) 'Cmd',
        if (keys.isShiftPressed) 'Shift',
        label == ' ' ? 'Space' : label,
      ].join('+'),
    );
    return false;
  }

  /// A Windows web view handles its number chords outside Flutter's keyboard.
  void pageNumber(int number) {
    if (_recordKeys) _noteKey('Ctrl+$number');
  }

  void _noteKey(String name) {
    final field = FocusManager.instance.primaryFocus?.context
        ?.findAncestorWidgetOfExactType<EditableText>();
    if (field?.obscureText ?? false) return;
    add('key', {'key': name});
  }

  Json get report => {
    'stoppedAppId': stoppedAppId,
    'conversationId': stoppedConversationId,
    'startedAt': startedAt?.toIso8601String(),
    'endedAt': endedAt?.toIso8601String(),
    'droppedEvents': dropped,
    if (refusedPageNotes > 0) 'refusedPageNotes': refusedPageNotes,
    'events': List.of(events),
    if (pictures > 0)
      'pictures': {
        for (final MapEntry(:key, :value) in _pictures.entries)
          '$key': base64Encode(value),
      },
  };

  /// How many page pictures the recording holds.
  int get pictures => _pictures.length;

  /// Adds a picture of [tab]'s page, a JPEG taken [at], with an event that
  /// numbers it. One the same as the tab's last is left out, so a page that
  /// does not change costs one picture. Past [maxPictures] the recording
  /// keeps its first, how things were, and its newest.
  void picture(
    String tab,
    Uint8List jpeg,
    Json details, {
    required DateTime at,
  }) {
    if (!recording || listEquals(_lastPicture[tab], jpeg)) return;
    _lastPicture[tab] = jpeg;
    if (_pictures.length >= maxPictures) {
      final number = _pictures.keys.elementAt(1);
      final dropped = _pictures.remove(number);
      _lastPicture.removeWhere((_, last) => identical(last, dropped));
      events.removeWhere((event) => event['picture'] == number);
    }
    _pictures[++_pictured] = jpeg;
    add('picture', {'picture': _pictured, ...details}, at: at);
  }

  static final _activityId = RegExp(r'^[a-z][a-z0-9._-]{0,63}$');

  /// App fields are untrusted. Only bounded identifiers reach the timeline.
  void appActivity(String appId, String tab, Json data, int length) {
    if (!recording) return;
    final name = data['name'], phase = data['phase'];
    final target = data['target'], code = data['code'];
    bool identifier(dynamic value) =>
        value is String && _activityId.hasMatch(value);
    if (length > 1024 ||
        !identifier(name) ||
        !const {'started', 'succeeded', 'failed'}.contains(phase) ||
        (data.containsKey('target') && !identifier(target)) ||
        (data.containsKey('code') &&
            (phase != 'failed' || !identifier(code)))) {
      refusedPageNotes++;
      return;
    }
    pageNote({
      'kind': 'app activity',
      'appId': appId,
      'tab': tab,
      'name': name,
      'phase': phase,
      'target': ?target,
      'code': ?code,
    });
  }

  /// Adds a note at receipt time. A Browser trace supplies [atMs] on the
  /// page's clock. Any script in the page can send one, so its time is kept
  /// within the recording's last two seconds.
  void pageNote(Json details, [int? atMs]) {
    if (!recording) return;
    if (_pageNotes >= maxPageNotes) {
      events.removeAt(events.indexWhere((event) => event['type'] == 'page'));
      _pageNotes--;
      dropped++;
    }
    _pageNotes++;
    if (atMs == null) {
      add('page', details);
      return;
    }
    final now = DateTime.now().microsecondsSinceEpoch;
    final earliest = max(startedAt!.microsecondsSinceEpoch, now - 2000000);
    add(
      'page',
      details,
      at: DateTime.fromMicrosecondsSinceEpoch(
        (atMs * 1000).clamp(earliest, now),
        isUtc: true,
      ),
    );
  }

  /// [at] places an event that happened earlier in time order.
  void add(String type, Json details, {DateTime? at}) {
    if (!recording) return;
    if (events.length >= maxEvents) {
      // The few pictures keep their events, which name them.
      final oldest = events.indexWhere((event) => event['type'] != 'picture');
      if (events.removeAt(oldest)['type'] == 'page') _pageNotes--;
      dropped++;
    }
    final time = (at ?? DateTime.now()).toUtc();
    var index = events.length;
    while (index > 0 &&
        time.isBefore(DateTime.parse(events[index - 1]['at'] as String))) {
      index--;
    }
    final event = {
      'at': time.toIso8601String(),
      'type': type,
      ..._trim(details) as Json,
    };
    events.insert(index, event);
    onEvent?.call(event);
  }

  void action(String name, [Json details = const {}]) =>
      add('action', {'name': name, ...details});

  void exchange(
    String method,
    String path,
    String? body, {
    int? status,
    String? reply,
    Object? failure,
    required Duration elapsed,
  }) {
    if (!recording) return;
    // The workspace polls repeatedly; keep only replies that changed.
    if (method == 'GET' && reply != null) {
      if (_lastReply[path] == reply) return;
      _lastReply[path] = reply;
    }
    add('request', {
      'method': method,
      'path': path,
      'body': ?_decode(body),
      'status': ?status,
      'reply': ?_decode(reply),
      'failure': ?failure?.toString(),
      'ms': elapsed.inMilliseconds,
    });
  }

  static Object? _decode(String? text) {
    if (text == null || text.isEmpty) return null;
    try {
      return jsonDecode(text);
    } on FormatException {
      return text;
    }
  }

  // Long values such as image data would bury the useful events.
  static Object? _trim(Object? value) => switch (value) {
    String text when text.length > maxText =>
      '${text.substring(0, maxText)}… (${text.length} characters)',
    Map map => map.map((key, item) => MapEntry(key.toString(), _trim(item))),
    List list => list.map(_trim).toList(),
    _ => value,
  };
}
