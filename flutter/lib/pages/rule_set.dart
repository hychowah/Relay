// Desktop only. The Browser's ad blocking rules: [RuleSet], matched against
// each request a Windows page makes (on the Mac WebKit matches those itself),
// and [PageRules], for the page a tab itself loads on both platforms.
import 'dart:convert';

import '../relay_records.dart';

/// What a request loads, as the rules name it. WebView2 tells only some
/// kinds apart; a request of unknown kind matches only rules without types.
enum RequestType {
  script,
  image,
  stylesheet,
  font,
  media,
  xhr,
  websocket,
  ping,
  frame,
  other,
}

/// The rules as the service sends them: `RuleSet` in
/// server/filter-lists.ts, the only definition of the format, which has
/// already dropped everything Relay does not support. Built once per version
/// off the main isolate; nothing here throws on rules of that format.
class RuleSet {
  RuleSet.fromJson(Json json)
    : version = json['version'] as String,
      _block = _Index([for (final rule in json['block'] as List) _Rule(rule)]),
      _allow = _Index([for (final rule in json['allow'] as List) _Rule(rule)]),
      _allowSites = _strings(json['allowSites']),
      _hide = json['hide'] as Json;

  final String version;
  final _Index _block, _allow;
  final List<String> _allowSites;
  final Json _hide;

  /// Whether a page at [page] must not load [request]. The page itself is
  /// never refused, and nothing on a site the lists let off.
  bool refuses(Uri request, RequestType? type, Uri page) {
    final pageHost = page.host.toLowerCase();
    if (!request.isScheme('http') && !request.isScheme('https') ||
        request == page ||
        _onAny(pageHost, _allowSites)) {
      return false;
    }
    final url = request.toString(), lower = url.toLowerCase();
    final third = _base(request.host.toLowerCase()) != _base(pageHost);
    bool matches(_Rule rule) => rule.matches(url, lower, type, third, pageHost);
    return _block.any(request, url, matches) &&
        !_allow.any(request, url, matches);
  }

  /// What assets/page_ad_hiding.js needs to hide elements: the hiding rules,
  /// the sites the lists let off and the sites in [off].
  String hidingData(Iterable<String> off) =>
      jsonEncode({..._hide, 'allowSites': _allowSites, 'off': off.toList()});
}

/// The rules for the page a Browser tab itself loads, as the service sends
/// them: `PageRules` and `allowSites` in server/filter-lists.ts. Both desktop
/// platforms match them here, before the load starts.
class PageRules {
  PageRules.fromJson(Json json)
    : version = json['version'] as String,
      _block = _index(json['block']),
      _popup = _index(json['popup']),
      _popupAllow = _index(json['popupAllow']),
      _allowSites = _strings(json['allowSites']);

  final String version;
  final _Index _block, _popup, _popupAllow;
  final List<String> _allowSites;

  static _Index _index(Object? rules) =>
      _Index([for (final rule in rules as List) _Rule(rule)]);

  /// Whether a tab must not load [page] when the page at [from] sends it
  /// there: the tab's current page or, for a new tab in its first seconds
  /// ([popup]), the page that opened it. Rules' sites and party are
  /// [from]'s; nothing is refused from or to a site the lists let off.
  bool refuses(Uri page, Uri from, {required bool popup}) {
    final pageHost = page.host.toLowerCase(),
        fromHost = from.host.toLowerCase();
    if (!page.isScheme('http') && !page.isScheme('https') ||
        _onAny(fromHost, _allowSites) ||
        _onAny(pageHost, _allowSites)) {
      return false;
    }
    final url = page.toString(), lower = url.toLowerCase();
    final third = _base(pageHost) != _base(fromHost);
    bool matches(_Rule rule) => rule.matches(url, lower, null, third, fromHost);
    return _block.any(page, url, matches) ||
        popup &&
            _popup.any(page, url, matches) &&
            !_popupAllow.any(page, url, matches);
  }
}

List<String> _strings(Object? list) => [
  for (final item in list as List) item as String,
];

/// Whether [host] is [site] or one of its subdomains.
bool onSite(String host, String site) =>
    host == site ||
    host.length > site.length &&
        host.endsWith(site) &&
        host[host.length - site.length - 1] == '.';

bool _onAny(String host, List<String> sites) =>
    sites.any((site) => onSite(host, site));

// The site a host belongs to, near enough to tell first from third party
// without the public suffix list: its last two labels, or three under a
// country's registry label, such as example.co.uk. Mistakes call some third
// parties first parties, so they block less, not more.
String _base(String host) {
  final labels = host.split('.');
  if (labels.length < 3 || RegExp(r'^[0-9.]+$').hasMatch(host)) return host;
  final take =
      labels.last.length == 2 && _registries.contains(labels[labels.length - 2])
      ? 3
      : 2;
  return labels.sublist(labels.length - take).join('.');
}

/// Whether [a] and [b] are hosts of one site, as [_base] judges it: a
/// mistake takes two sites for one.
bool sameSite(String a, String b) =>
    _base(a.toLowerCase()) == _base(b.toLowerCase());

const _registries = {
  'co',
  'com',
  'net',
  'org',
  'gov',
  'edu',
  'ac',
  'or',
  'ne',
  'go',
};

class _Rule {
  _Rule(Object? json)
    : pattern = (json as Json)['pattern'] as String,
      matchCase = json['matchCase'] == true,
      types = json['types'] == null
          ? null
          : {
              for (final type in json['types'] as List)
                RequestType.values.byName(type as String),
            },
      party = json['party'] as String?,
      sites = json['sites'] == null ? null : _strings(json['sites']),
      notSites = json['notSites'] == null ? null : _strings(json['notSites']);

  final String pattern;
  final bool matchCase;
  final Set<RequestType>? types;
  final String? party;
  final List<String>? sites, notSites;
  bool matches(
    String url,
    String lower,
    RequestType? type,
    bool third,
    String pageHost,
  ) {
    if (types != null && (type == null || !types!.contains(type))) return false;
    if (party != null && (party == 'third') != third) return false;
    if (sites != null && !_onAny(pageHost, sites!)) return false;
    if (notSites != null && _onAny(pageHost, notSites!)) return false;
    return _patternMatches(pattern, matchCase ? url : lower);
  }

  /// The host a `||host^` rule names, by which it is found.
  String? get host =>
      RegExp(r'^\|\|([a-z0-9.-]+)[\^/]').firstMatch(pattern)?[1];

  /// A word of the pattern every address it matches contains whole, by which
  /// a rule without a host is found: the longest run of letters and digits
  /// that a wildcard does not touch.
  String? get token {
    String? best;
    for (final match in _word.allMatches(pattern.toLowerCase())) {
      // A word at either end of the pattern may be part of a longer one.
      if (match.start == 0 ||
          match.end == pattern.length ||
          pattern[match.start - 1] == '*' ||
          pattern[match.end] == '*') {
        continue;
      }
      if (match[0]!.length >= 3 &&
          !_common.contains(match[0]) &&
          (best == null || match[0]!.length > best.length)) {
        best = match[0];
      }
    }
    return best;
  }
}

final _word = RegExp('[a-z0-9%]+');
// Words nearly every address has, which would find a rule for every request.
const _common = {'http', 'https', 'www', 'com', 'net', 'org'};

// Rules by the host they name, or by a word of their pattern; the few with
// neither are tried for every request.
class _Index {
  _Index(List<_Rule> rules) {
    for (final rule in rules) {
      final host = rule.host;
      if (host != null) {
        (_byHost[host] ??= []).add(rule);
      } else if (rule.token case final token?) {
        (_byToken[token] ??= []).add(rule);
      } else {
        _rest.add(rule);
      }
    }
  }

  final _byHost = <String, List<_Rule>>{};
  final _byToken = <String, List<_Rule>>{};
  final _rest = <_Rule>[];

  bool any(Uri request, String url, bool Function(_Rule) matches) {
    final labels = request.host.toLowerCase().split('.');
    for (var i = 0; i < labels.length; i++) {
      if (_byHost[labels.sublist(i).join('.')]?.any(matches) == true) {
        return true;
      }
    }
    for (final word in _word.allMatches(url.toLowerCase())) {
      if (_byToken[word[0]]?.any(matches) == true) return true;
    }
    return _rest.any(matches);
  }
}

// Whether [url] matches an Adblock Plus [pattern], without a regular
// expression, whose backtracking a list's wildcards could make take
// minutes: each part between `*`s is found at its leftmost place after the
// part before it, which is exact for these patterns and takes time in
// proportion to the address's length for each part.
bool _patternMatches(String pattern, String url) {
  var rest = pattern;
  final host = rest.startsWith('||'), start = !host && rest.startsWith('|');
  if (host) rest = rest.substring(2);
  if (start) rest = rest.substring(1);
  final end = rest.endsWith('|');
  if (end) rest = rest.substring(0, rest.length - 1);
  final parts = rest.split('*');

  // Where the first part may begin: at the start, at the start of the host
  // or one of its labels, or anywhere.
  final Iterable<int> firsts = start
      ? const [0]
      : host
      ? _labelStarts(url)
      : Iterable<int>.generate(url.length + 1);
  for (final first in firsts) {
    var at = _matchAt(parts.first, url, first);
    if (at < 0) continue;
    if (parts.length == 1) {
      if (!end || at == url.length) return true;
      continue;
    }
    for (var i = 1; i < parts.length && at >= 0; i++) {
      final last = i == parts.length - 1;
      at = last && end
          ? _endingAt(parts[i], url, at)
          : _find(parts[i], url, at);
    }
    if (at >= 0) return true;
    // The first part's later places start no better match.
    if (!start && !host) return false;
  }
  return false;
}

// The end of [part] matched at [at], or -1. `^` is a separator or the end.
int _matchAt(String part, String url, int at) {
  for (var i = 0; i < part.length; i++) {
    final char = part[i];
    if (char == '^') {
      if (at == url.length) continue;
      if (!_separator(url.codeUnitAt(at))) return -1;
      at++;
    } else {
      if (at >= url.length || url[at] != char) return -1;
      at++;
    }
  }
  return at;
}

// The end of [part]'s leftmost match from [from] on, or -1.
int _find(String part, String url, int from) {
  for (var at = from; at <= url.length; at++) {
    final matched = _matchAt(part, url, at);
    if (matched >= 0) return matched;
  }
  return -1;
}

// [url]'s length when [part] matches at its very end from [from] on, or -1.
int _endingAt(String part, String url, int from) {
  for (var at = from; at <= url.length; at++) {
    if (_matchAt(part, url, at) == url.length) return url.length;
  }
  return -1;
}

// The start of the address's host and of each label in it.
Iterable<int> _labelStarts(String url) sync* {
  final scheme = url.indexOf('://');
  if (scheme < 0) return;
  final start = scheme + 3;
  yield start;
  for (var i = start; i < url.length; i++) {
    final char = url[i];
    if (char == '/' || char == ':' || char == '?' || char == '#') return;
    if (char == '.') yield i + 1;
  }
}

// Any character but a letter, a digit or `_-.%`.
bool _separator(int code) =>
    !(code >= 0x30 && code <= 0x39 ||
        code >= 0x41 && code <= 0x5a ||
        code >= 0x61 && code <= 0x7a ||
        code == 0x5f || // _
        code == 0x2d || // -
        code == 0x2e || // .
        code == 0x25); // %
