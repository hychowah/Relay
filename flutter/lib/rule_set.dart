// Desktop only (Windows). The Browser's ad blocking rules, matched against
// each request a Windows page makes; on the Mac WebKit matches them itself.
import 'dart:convert';

import 'relay_records.dart';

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
    final url = request.toString();
    final third = _base(request.host.toLowerCase()) != _base(pageHost);
    bool matches(_Rule rule) => rule.matches(url, type, third, pageHost);
    return _block.any(request, url, matches) &&
        !_allow.any(request, url, matches);
  }

  /// What assets/page_ad_hiding.js needs to hide elements: the hiding rules,
  /// the sites the lists let off and the sites in [off].
  String hidingData(Iterable<String> off) =>
      jsonEncode({..._hide, 'allowSites': _allowSites, 'off': off.toList()});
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
// short second-level label of a country, such as example.co.uk. Mistakes
// call some third parties first parties, so they block less, not more.
String _base(String host) {
  final labels = host.split('.');
  if (labels.length < 3 || RegExp(r'^[0-9.]+$').hasMatch(host)) return host;
  final take = labels.last.length == 2 && labels[labels.length - 2].length <= 3
      ? 3
      : 2;
  return labels.sublist(labels.length - take).join('.');
}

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
  // Built at the first request that needs it: most rules never do.
  RegExp? _regExp;

  bool matches(String url, RequestType? type, bool third, String pageHost) {
    if (types != null && (type == null || !types!.contains(type))) return false;
    if (party != null && (party == 'third') != third) return false;
    if (sites != null && !_onAny(pageHost, sites!)) return false;
    if (notSites != null && _onAny(pageHost, notSites!)) return false;
    return (_regExp ??= _toRegExp()).hasMatch(url);
  }

  RegExp _toRegExp() {
    var rest = pattern, start = '', end = '';
    if (rest.startsWith('||')) {
      start = r'^[a-z][a-z0-9+.-]*://([^/:?#]*\.)?';
      rest = rest.substring(2);
    } else if (rest.startsWith('|')) {
      start = '^';
      rest = rest.substring(1);
    }
    if (rest.endsWith('|')) {
      end = r'$';
      rest = rest.substring(0, rest.length - 1);
    }
    final body = rest
        .split('')
        .map(
          (char) => switch (char) {
            '*' => '.*',
            '^' => r'([^a-zA-Z0-9_.%-]|$)',
            _ => RegExp.escape(char),
          },
        )
        .join();
    return RegExp('$start$body$end', caseSensitive: matchCase);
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
