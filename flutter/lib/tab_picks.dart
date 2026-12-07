// What the tab search remembers of the results the user picked.
import 'dart:async';
import 'dart:convert';

import 'package:shared_preferences/shared_preferences.dart';

import 'workspace.dart';

/// The results the user picked in the tab search, saved on this device only.
/// A pick belongs to the tab's website (its origin, such as
/// https://claude.ai), or to its app for an app tab, and to the text typed
/// when it was made. It counts toward a later search whose text is that text
/// or its start, so "cla" counts a pick made after typing "claude". Only the
/// [_most] website-and-text pairs picked most recently are kept.
class TabPicks {
  TabPicks(this._prefs) {
    if (_prefs.getString(_savedKey) case final saved?) {
      for (final item in jsonDecode(saved) as List<dynamic>) {
        final [String text, String site, int picks] = item as List<dynamic>;
        _picks[(text: text, site: site)] = picks;
      }
    }
  }

  static const _savedKey = 'tabPicks', _most = 200;
  final SharedPreferences _prefs;
  // Oldest pick first: a map keeps its keys in the order they were added.
  final _picks = <({String text, String site}), int>{};

  /// Adds a pick of [tab] made after typing [text]. A pick with nothing
  /// typed, or of a tab without a website or app, is not kept.
  void add(WorkspaceTab tab, String text) {
    final typed = _normal(text), site = _site(tab);
    if (typed.isEmpty || site == null) return;
    final key = (text: typed, site: site);
    _picks[key] = (_picks.remove(key) ?? 0) + 1;
    while (_picks.length > _most) {
      _picks.remove(_picks.keys.first);
    }
    unawaited(
      _prefs.setString(
        _savedKey,
        jsonEncode([
          for (final MapEntry(:key, :value) in _picks.entries)
            [key.text, key.site, value],
        ]),
      ),
    );
  }

  /// How often [tab]'s website or app was picked after typing [text] or a
  /// text that starts with it.
  int count(WorkspaceTab tab, String text) {
    final typed = _normal(text), site = _site(tab);
    if (typed.isEmpty || site == null) return 0;
    var picks = 0;
    for (final MapEntry(:key, :value) in _picks.entries) {
      if (key.site == site && key.text.startsWith(typed)) picks += value;
    }
    return picks;
  }
}

String _normal(String text) =>
    text.trim().toLowerCase().replaceAll(RegExp(r'\s+'), ' ');

/// The origin of a Browser tab's http(s) address, or an app tab's app.
String? _site(WorkspaceTab tab) {
  if (!tab.isBrowser) return tab.appId == null ? null : 'app:${tab.appId}';
  final address = Uri.tryParse(tab.address ?? '');
  return address != null &&
          (address.isScheme('http') || address.isScheme('https')) &&
          address.host.isNotEmpty
      ? address.origin
      : null;
}
