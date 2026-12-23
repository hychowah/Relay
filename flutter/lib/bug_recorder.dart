import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';

import 'relay_records.dart';

/// Notes user actions, server exchanges and errors, to save on the server as
/// a report: a bug or a request. It notes at one of two levels:
///
/// - In the background ([keepRecent]), for a bug seen once: the last
///   [recentFor], in memory only, without the text the user types
///   ([RecordingOnly]) or what requests and replies hold.
/// - In a [recording], which the user starts: everything from [start] on.
///
/// Every caller notes the same things at both levels; what a note keeps is
/// decided here.
class BugRecorder extends ChangeNotifier {
  static const maxEvents = 2000, maxText = 4000;

  /// The most of one text that a note in the background keeps.
  static const _maxRecentText = 500;

  /// How far back the background's notes go.
  static const recentFor = Duration(minutes: 2);

  /// The most notes web pages may hold in one recording, so that a page
  /// cannot push Relay's own events out. Past it the oldest page note goes,
  /// counted in [dropped]: the newest tell most about the bug being shown.
  static const maxPageNotes = 1000;
  int _pageNotes = 0;

  /// The most page pictures a report holds, each some tens of KB: a
  /// recording's first, how things were, and its newest; in the background
  /// the newest.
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
  // What each address last answered, with the note that says so: a repeated
  // answer is left out only while that note is held.
  final _lastReply = <String, (String, Json)>{};
  DateTime? startedAt, endedAt;
  bool _noting = false, _background = false, _describing = false;

  /// Whether anything is being noted, by a recording or in the background.
  bool get noting => _noting;

  /// Whether what is held was kept in the background, not recorded.
  bool get background => _background;

  /// Whether the user's own recording is on.
  bool get recording => _noting && !_background;

  /// Whether what happens now is the problem, not yet the user describing it.
  bool get reproducing => _noting && !_describing;

  /// How many events a recording let go for want of room.
  int dropped = 0;

  String? stoppedAppId;
  String? stoppedConversationId;
  (String?, String?)? _focus;
  void focus(String? appId, String? tabId, {String phase = 'changed'}) {
    if (!reproducing || (phase == 'changed' && (tabId, appId) == _focus)) {
      return;
    }
    _focus = (tabId, appId);
    add('focus', {'phase': phase, 'appId': appId, 'tabId': tabId});
  }

  /// Starts the user's recording, from empty.
  void start() => _begin(background: false);

  /// Starts noting in the background, from empty, so that nothing of a
  /// recording stays.
  void keepRecent() => _begin(background: true);

  void _begin({required bool background}) {
    _background = background;
    stoppedAppId = null;
    stoppedConversationId = null;
    _focus = (null, null);
    events.clear();
    _typed = null;
    _lastReply.clear();
    dropped = 0;
    _pageNotes = 0;
    _pictures.clear();
    _lastPicture.clear();
    _pictured = 0;
    refusedPageNotes = 0;
    _away = Duration.zero;
    startedAt = DateTime.now().toUtc();
    endedAt = null;
    resume();
  }

  /// Notes nothing more and keeps what is held, for [report].
  void stop() {
    if (!_noting) return;
    _letAge();
    endedAt = DateTime.now().toUtc();
    _noting = false;
    _listenToKeys();
  }

  // How long [stop] held the notes from before [endedAt], which does not age
  // them: a save that fails after a long description must not lose them.
  Duration _away = Duration.zero;

  /// Goes on at the same level, for example after a save failed.
  void resume() {
    if (!_noting && endedAt != null) {
      _away += DateTime.now().difference(endedAt!);
    }
    _noting = true;
    _describing = false;
    _listenToKeys();
  }

  void _listenToKeys() {
    HardwareKeyboard.instance.removeHandler(_key);
    if (reproducing) HardwareKeyboard.instance.addHandler(_key);
    notifyListeners();
  }

  /// Marks where the reproduction ended. Noting goes on while the user
  /// describes the bug, but not of the keys typed for that; [resume] notes
  /// them again.
  void stopPressed({String? appId, String? tabId, String? conversationId}) {
    stoppedAppId = appId;
    stoppedConversationId = conversationId;
    focus(appId, tabId, phase: 'stop');
    action('stop pressed');
    _describing = true;
    _listenToKeys();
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
  /// "Ctrl+Shift+F", so typed text can be read back from a recording; the
  /// background counts the characters typed instead. Not while the focus is
  /// in a field that hides its text, such as an API key's.
  bool _key(KeyEvent event) {
    if (event is! KeyDownEvent || _modifiers.contains(event.logicalKey)) {
      return false;
    }
    final keys = HardwareKeyboard.instance;
    final label = event.logicalKey.keyLabel;
    // Alt, or Ctrl+Alt as AltGr, types characters on some layouts.
    final shortcut =
        !keys.isAltPressed && (keys.isControlPressed || keys.isMetaPressed);
    if (_background && !shortcut && _types(event.character ?? label)) {
      _noteTyped();
      return false;
    }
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
    if (reproducing) _noteKey('Ctrl+$number');
  }

  static bool get _hiddenField =>
      FocusManager.instance.primaryFocus?.context
          ?.findAncestorWidgetOfExactType<EditableText>()
          ?.obscureText ??
      false;

  void _noteKey(String name) {
    if (!_hiddenField) add('key', {'key': name});
  }

  // Whether [text], a key's character or else its name, is one character:
  // Enter and the like come as control characters, and macOS gives arrow and
  // function keys private ones.
  static bool _types(String text) =>
      text.characters.length == 1 &&
      !RegExp(r'[\x00-\x1f\x7f\uf700-\uf8ff]').hasMatch(text);

  // The note that counts the characters being typed, and its count.
  (Json, int)? _typed;

  void _noteTyped() {
    if (_hiddenField) return;
    if (_typed case (final note, final count)
        when identical(note, events.lastOrNull)) {
      note['key'] = 'typed ${count + 1} characters';
      note['at'] = DateTime.now().toUtc().toIso8601String();
      _typed = (note, count + 1);
    } else if (add('key', {'key': 'typed 1 character'}) case final note?) {
      _typed = (note, 1);
    }
  }

  Json get report => {
    'stoppedAppId': stoppedAppId,
    'conversationId': stoppedConversationId,
    'background': _background,
    'startedAt': _background && events.isNotEmpty
        ? events.first['at']
        : startedAt?.toIso8601String(),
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
  /// does not change costs one picture.
  void picture(
    String tab,
    Uint8List jpeg,
    Json details, {
    required DateTime at,
  }) {
    if (!_noting || listEquals(_lastPicture[tab], jpeg)) return;
    if (_pictures.length >= maxPictures) {
      final number = _pictures.keys.elementAt(_background ? 0 : 1);
      _letGo(events.firstWhere((event) => event['picture'] == number));
    }
    _lastPicture[tab] = jpeg;
    _pictures[++_pictured] = jpeg;
    add('picture', {'picture': _pictured, ...details}, at: at);
  }

  static final _activityId = RegExp(r'^[a-z][a-z0-9._-]{0,63}$');

  /// App fields are untrusted. Only bounded identifiers reach the timeline.
  void appActivity(String appId, String tab, Json data, int length) {
    if (!_noting) return;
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
  /// within the last two seconds. A note from before [startedAt], which a
  /// page sends late when the recorder changes level, is left out.
  void pageNote(Json details, [int? atMs]) {
    if (!_noting) return;
    final started = startedAt!;
    if (atMs != null && atMs < started.millisecondsSinceEpoch) return;
    if (_pageNotes >= maxPageNotes) {
      _drop(events.firstWhere((event) => event['type'] == 'page'));
    }
    _pageNotes++;
    if (atMs == null) {
      add('page', details);
      return;
    }
    final now = DateTime.now().microsecondsSinceEpoch;
    final earliest = max(started.microsecondsSinceEpoch, now - 2000000);
    add(
      'page',
      details,
      at: DateTime.fromMicrosecondsSinceEpoch(
        (atMs * 1000).clamp(earliest, now),
        isUtc: true,
      ),
    );
  }

  /// Adds a note and returns it, null when nothing is noted. [at] places an
  /// event that happened earlier in time order.
  Json? add(String type, Json details, {DateTime? at}) {
    if (!_noting) return null;
    if (_background) _letAge();
    if (events.length >= maxEvents) {
      // The few pictures keep their events, which name them.
      _drop(events.firstWhere((event) => event['type'] != 'picture'));
    }
    final time = (at ?? DateTime.now()).toUtc();
    var index = events.length;
    while (index > 0 &&
        time.isBefore(DateTime.parse(events[index - 1]['at'] as String))) {
      index--;
    }
    final kept = _trim(details) as Json;
    // With this, [maxEvents] and [maxPictures] the background has a fixed
    // limit whatever is noted. The short fields say what the note was.
    final size = _background ? jsonEncode(kept).length : 0;
    if (size > maxText) {
      kept.removeWhere((_, value) => value is Map || value is List);
      kept['leftOut'] = '$size characters';
    }
    final event = {'at': time.toIso8601String(), 'type': type, ...kept};
    events.insert(index, event);
    onEvent?.call(event);
    return event;
  }

  void _letAge() {
    if (!_background) return;
    final now = DateTime.now();
    while (events.isNotEmpty) {
      final at = DateTime.parse(events.first['at'] as String);
      final away = at.isAfter(endedAt ?? at) ? Duration.zero : _away;
      if (now.difference(at) <= recentFor + away) return;
      _letGo(events.first);
    }
  }

  void _drop(Json event) {
    _letGo(event);
    if (!_background) dropped++;
  }

  // Removes [event] with all that is kept for it, so that the same reply or
  // picture is noted again when it next comes.
  void _letGo(Json event) {
    events.removeAt(events.indexWhere((held) => identical(held, event)));
    if (event['type'] == 'page') _pageNotes--;
    _lastReply.removeWhere((_, last) => identical(last.$2, event));
    if (event['type'] == 'picture') {
      final gone = _pictures.remove(event['picture']);
      _lastPicture.removeWhere((_, last) => identical(last, gone));
    }
  }

  void action(String name, [Json details = const {}]) =>
      add('action', {'name': name, ...details});

  /// Notes a request and its answer. The background leaves out what they
  /// hold and a path's query, which can be typed text; a report has the
  /// server's own record of the conversation.
  void exchange(
    String method,
    String path,
    String? body, {
    int? status,
    String? reply,
    Object? failure,
    required Duration elapsed,
  }) {
    if (!_noting) return;
    final address = _background ? '${path.hashCode}' : path;
    if (_background) path = _withoutQuery(path);
    // The workspace polls repeatedly; keep only replies that changed. In the
    // background a reply is told by its size, so that none is held.
    final seen = _background ? '$status ${reply?.length}' : reply;
    final poll = method == 'GET' && reply != null;
    if (poll && _lastReply[address]?.$1 == seen) return;
    final failed = (status ?? 0) >= 400;
    final event = add('request', {
      'method': method,
      'path': path,
      if (!_background) 'body': ?_decode(body),
      'status': ?status,
      if (!_background || failed)
        'reply': ?_decode(reply)
      else
        'replySize': ?reply?.length,
      if (failure != null)
        'failure': _background ? _withoutQuery('$failure') : '$failure',
      'ms': elapsed.inMilliseconds,
    });
    if (poll) _lastReply[address] = (seen!, event!);
  }

  static String _withoutQuery(String text) =>
      text.replaceAll(RegExp(r'\?\S*'), '');

  static Object? _decode(String? text) {
    if (text == null || text.isEmpty) return null;
    try {
      return jsonDecode(text);
    } on FormatException {
      return text;
    }
  }

  int get _textLimit => _background ? _maxRecentText : maxText;

  // Long values such as image data would bury the useful events.
  Object? _trim(Object? value) => switch (value) {
    RecordingOnly(:final value, :final brief) => _trim(
      _background ? brief : value,
    ),
    String text when text.length > _textLimit =>
      '${text.substring(0, _textLimit)}… (${text.length} characters)',
    Map map => map.map((key, item) => MapEntry(key.toString(), _trim(item))),
    List list => list.map(_trim).toList(),
    _ => value,
  };
}

/// A detail of a note that can hold text the user typed: a recording keeps
/// [value], and the background only [brief].
class RecordingOnly {
  const RecordingOnly(this.value) : brief = null;
  RecordingOnly.typed(String text)
    : value = text,
      brief = 'typed ${text.length} characters';
  final Object? value;
  final String? brief;
}
