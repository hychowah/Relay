// Desktop only. The Browser's ad blocker: which sites it is off for, the
// rules it gets from the service, each tab's count of blocked loads, and the
// shield in the toolbar's pill. WebKit blocks what pages load on the Mac
// (macos/Runner/BrowserAdBlock.swift); rule_set.dart and
// assets/page_ad_hiding.js block it on Windows. Each tab decides here which
// pages it may load itself, by rule_set.dart's PageRules.
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:isolate';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_wkwebview/webview_flutter_wkwebview.dart';

import 'page_surface.dart';
import '../relay_api.dart';
import 'rule_set.dart';
import 'windows_web_view.dart';

const _browserChannel = MethodChannel('app.relay/browser');
const _adBlockChannel = MethodChannel('app.relay/ad-block');

/// Desktop only. Blocks ads and trackers in Browser tabs, by the rules the
/// service makes from EasyList, EasyPrivacy and uBlock filters: it refuses
/// their loads and hides their elements, keeps a tab from loading an ad page
/// and closes an ad a page opens in a new tab. With or without rules, a page
/// that opens a tab cannot at once move its own tab to another site. It is
/// on for every site except those the user turns it off for, which this
/// device remembers. A tab without rules yet, or whose engine refuses them,
/// loads every request.
class BrowserAdBlock {
  BrowserAdBlock(
    this._api,
    this._prefs, {
    this._folder = getApplicationSupportDirectory,
  }) : _off = {...?_prefs.getStringList(_offKey)} {
    if (Platform.isMacOS) _adBlockChannel.setMethodCallHandler(_macCall);
  }

  static const _offKey = 'adBlockOffSites';
  final RelayApi _api;
  final SharedPreferences _prefs;
  // Windows: where the last rules are kept for the next start.
  final Future<Directory> Function() _folder;
  final Set<String> _off;
  final _tabs = <_TabBlocking>{};
  // Windows only: the rules this device matches itself.
  RuleSet? _rules;
  PageRules? _pages;
  // Mac only: the version of lists WebKit could not compile.
  String? _refused;
  DateTime? _checked;

  /// Gets the current rules now and checks for new ones every hour, as often
  /// as the service makes them, so a fixed rule reaches a running app without
  /// a restart; until a check succeeds, such as while the service still
  /// fetches the lists, it tries again every ten minutes.
  void start() {
    unawaited(_update());
    Timer.periodic(const Duration(minutes: 10), (_) {
      final checked = _checked;
      if (checked == null ||
          DateTime.now().difference(checked) >= const Duration(hours: 1)) {
        unawaited(_update());
      }
    });
  }

  /// Whether blocking is on for the page at [url].
  bool onFor(String url) {
    final host = Uri.tryParse(url)?.host.toLowerCase() ?? '';
    return host.isEmpty || !_off.any((site) => onSite(host, site));
  }

  /// Blocks on [controller]'s Browser page and counts what it blocks; call
  /// it after the page's navigation delegate is set. [changed] redraws the
  /// tab's bar. [refused] hears each page load refused while the page before
  /// stays, to end a pending navigation as a download does.
  Future<PageBlocking?> attach(
    WebViewController controller,
    void Function() changed, {
    required void Function() refused,
  }) async {
    final tab = _TabBlocking(this, controller, changed, refused);
    _tabs.add(tab);
    if (Platform.isWindows) {
      await filterWindowsRequests(
        controller.platform,
        refuses: (request, type, page) {
          final refused =
              onFor(page.toString()) &&
              (_rules?.refuses(request, type, page) ?? false);
          if (refused) tab._count(request);
          return refused;
        },
        refusesPage: (page) => !tab._allows(page),
        newPage: tab._newPage,
      );
      await tab._apply();
    }
    return tab;
  }

  // Each body of rules updates on its own; tabs keep the rules they have
  // until a later check succeeds.
  Future<void> _update() async {
    var updated = true;
    Future<void> update(Future<void> Function() body) async {
      try {
        await body();
      } catch (error) {
        updated = false;
        debugPrint('Ad blocking rules not updated: $error');
      }
    }

    await Future.wait([
      if (Platform.isMacOS) update(_updateWebKit),
      if (Platform.isWindows)
        update(
          () => _keep('rules', _rules?.version, RuleSet.fromJson, (rules) {
            _rules = rules;
            return _applyAll();
          }),
        ),
      update(
        () => _keep('pages', _pages?.version, PageRules.fromJson, (pages) {
          _pages = pages;
          return Future.value();
        }),
      ),
    ]);
    if (updated) _checked = DateTime.now();
  }

  Future<void> _updateWebKit() async {
    final version = await _browserChannel.invokeMethod<String>(
      'adBlockVersion',
    );
    // Lists WebKit refused are not fetched again; the tabs keep the lists
    // they had until the service has another version.
    final lists = await _api.adBlockRules('webkit', _refused ?? version);
    final failure = lists == null
        ? null
        : await _browserChannel.invokeMethod<String>(
            'adBlockRules',
            lists.body,
          );
    if (lists != null) _refused = failure == null ? null : lists.version;
    if (failure != null) {
      debugPrint('WebKit refused the ad blocking lists: $failure');
    }
  }

  // Brings the service's [body] of rules up to date on this device: at the
  // first check from the copy saved here, then from the service whenever it
  // has a newer [version] than the copy in use, saving that copy for the
  // next start. [use] takes each copy read.
  Future<void> _keep<T>(
    String body,
    String? version,
    T Function(Json json) parse,
    Future<void> Function(T rules) use,
  ) async {
    final file = File(
      '${(await _folder()).path}${Platform.pathSeparator}ad-block-$body.json',
    );
    Future<String> read(String text) async {
      final (rules, read) = await _parse(text, parse);
      await use(rules);
      return read;
    }

    if (version == null && await file.exists()) {
      try {
        version = await read(await file.readAsString());
      } catch (_) {
        // A copy cut short, or of an older format: fetch anew.
        await file.delete();
      }
    }
    final text = (await _api.adBlockRules(body, version))?.body;
    if (text == null) return;
    await read(text);
    final part = File('${file.path}.part');
    await part.writeAsString(text);
    await part.rename(file.path);
  }

  // Static, so that the isolate gets only the text and the parser, never
  // this object's own state.
  static Future<(T, String)> _parse<T>(String text, T Function(Json) parse) =>
      Isolate.run(() {
        final json = jsonDecode(text) as Json;
        return (parse(json), json['version'] as String);
      });

  // A copy: tabs open and close while this waits.
  Future<void> _applyAll() async {
    for (final tab in [..._tabs]) {
      await tab._apply();
    }
  }

  Future<void> _macCall(MethodCall call) async {
    if (call.method != 'blocked') return;
    final blocked = call.arguments as Map;
    for (final tab in _tabs) {
      if (tab._webKitView == blocked['view']) {
        tab._count(Uri.tryParse(blocked['url'] as String? ?? ''));
      }
    }
  }

  /// Turns blocking off for [site], or on again for [host]'s page, whichever
  /// saved site covers it, and applies that to every open tab.
  Future<void> _setOff(String site, String host, bool off) async {
    final before = _off.length;
    if (off) {
      _off.add(site);
    } else {
      _off.removeWhere((saved) => onSite(host, saved));
    }
    if (_off.length == before) return;
    await _prefs.setStringList(_offKey, _off.toList()..sort());
    await _applyAll();
  }
}

class _TabBlocking implements PageBlocking {
  _TabBlocking(this._owner, this._controller, this._changed, this._refused);

  final BrowserAdBlock _owner;
  final WebViewController _controller;
  final void Function() _changed, _refused;
  // While a page-opened tab is in its first seconds: the page that opened
  // it, and how to close the tab.
  Uri? _opener;
  void Function()? _close;
  Timer? _popupTime;
  // When this tab's page last opened a tab in front of it.
  DateTime? _openedTab;
  String _page = '';
  int _blocked = 0;
  final _blockedLoads = <String>[];
  Timer? _redraw;
  void Function()? _removeHiding;
  // One change of the tab's rules at a time.
  Future<void> _applying = Future.value();

  int? get _webKitView => Platform.isMacOS
      ? (_controller.platform as WebKitWebViewController).webViewIdentifier
      : null;

  String get _host => Uri.tryParse(_page)?.host.toLowerCase() ?? '';

  @override
  String? get site {
    final host = _host;
    if (host.isEmpty) return null;
    return host.startsWith('www.') ? host.substring(4) : host;
  }

  @override
  bool get on => _owner.onFor(_page);

  @override
  int get blocked => _blocked;

  @override
  List<String> get blockedLoads => List.unmodifiable(_blockedLoads);

  // On the Mac a main-frame load first puts the site's rules on the tab or
  // takes them off. Windows decides each request as it comes, pages
  // included, and learns of a new page from the page itself (see
  // [filterWindowsRequests]).
  @override
  Future<bool> navigating(String url) async {
    if (!Platform.isMacOS) return true;
    final page = Uri.tryParse(url);
    if (page != null && !_allows(page)) return false;
    await _macRules(_owner.onFor(url));
    return true;
  }

  @override
  void openedBy(Uri opener, void Function() close) {
    _opener = opener;
    _close = close;
    _popupTime = Timer(popupTime, () {
      _opener = null;
      _close = null;
    });
  }

  @override
  void openedTab() => _openedTab = DateTime.now();

  // Whether the tab may load [page]. A refused page is counted, and either
  // closes a page-opened tab in its first seconds or leaves the page before;
  // a tab-under always leaves the page, which is the one the person wanted.
  // The rules judge the page that sends the tab there, by its site.
  bool _allows(Uri page) {
    final opener = _opener, close = _close;
    final current = Uri.tryParse(_page) ?? Uri();
    if (_owner.onFor(current.toString()) && _tabUnder(page, current)) {
      _count(page);
      _refused();
      return false;
    }
    final from = opener ?? current;
    final pages = _owner._pages;
    if (pages == null ||
        !_owner.onFor(from.toString()) ||
        !pages.refuses(page, from, popup: opener != null)) {
      return true;
    }
    _count(page);
    if (close != null) {
      close();
    } else {
      _refused();
    }
    return false;
  }

  // Whether the page at [current] opened a tab in front a moment ago and
  // now sends this tab to another site.
  bool _tabUnder(Uri page, Uri current) {
    final opened = _openedTab;
    return opened != null &&
        DateTime.now().difference(opened) < tabUnderTime &&
        (page.isScheme('http') || page.isScheme('https')) &&
        !sameSite(page.host, current.host);
  }

  // From the page's new document on; a load that never replaces the page,
  // such as a download, leaves the page and its count as they were.
  @override
  void started(String url) {
    if (!Platform.isMacOS) return;
    _newPage(Uri.tryParse(url));
    unawaited(_apply());
  }

  @override
  Future<void> toggle() async {
    final site = this.site;
    if (site == null) return;
    await _owner._setOff(site, _host, on);
    _changed();
    await _controller.reload();
  }

  @override
  void dispose() {
    _owner._tabs.remove(this);
    _redraw?.cancel();
    _popupTime?.cancel();
    _removeHiding?.call();
  }

  void _newPage(Uri? page) {
    _page = page?.toString() ?? '';
    _blocked = 0;
    _blockedLoads.clear();
    _changed();
  }

  // Counts come in bursts while a page loads; the bar redraws a few times a
  // second at most. A query can carry personal data, so it is left out.
  void _count(Uri? load) {
    _blocked++;
    if (load != null && _blockedLoads.length < maxBlockedLoads) {
      _blockedLoads.add('${load.scheme}://${load.host}${load.path}');
    }
    _redraw ??= Timer(const Duration(milliseconds: 250), () {
      _redraw = null;
      _changed();
    });
  }

  Future<void> _macRules(bool on) => _browserChannel.invokeMethod<void>(
    'adBlock',
    {'view': _webKitView, 'on': on},
  );

  // Puts the current rules and sites on the tab: on the Mac whether its
  // page blocks; on Windows the hiding script, which takes effect from the
  // next page.
  Future<void> _apply() =>
      _applying = _applying.catchError((_) {}).then((_) async {
        if (Platform.isMacOS) return _macRules(on);
        final rules = _owner._rules;
        if (!Platform.isWindows || rules == null) return;
        _script ??= await rootBundle.loadString('assets/page_ad_hiding.js');
        _removeHiding?.call();
        _removeHiding = await addWindowsDocumentScript(
          _controller.platform,
          // A JSON string, which the page parses as plain data.
          _script!.replaceFirst(
            'RELAY_DATA',
            jsonEncode(rules.hidingData(_owner._off)),
          ),
        );
      });

  static String? _script;

  /// The most addresses a page keeps in [blockedLoads]: the first blocks,
  /// made while it loads, are the ones most likely to break it.
  static const maxBlockedLoads = 100;

  /// How long a page-opened tab is judged by the page that opened it and by
  /// popup rules: an ad's redirects take a second or two.
  static const popupTime = Duration(seconds: 10);

  /// How long after a page opens a tab in front it cannot send its own tab
  /// to another site. A tab-under script moves the tab at once, within about
  /// 0.1 s of the new tab; a person cannot click in the hidden tab that
  /// fast.
  static const tabUnderTime = Duration(seconds: 3);
}

/// Desktop only. The shield in a Browser tab's bar: blocking is on, with the
/// count of loads blocked on this page, or off for this site. Pressing it
/// turns blocking off or on for the site and reloads the page.
class AdBlockShield extends StatelessWidget {
  const AdBlockShield(this.blocking, {super.key});

  final PageBlocking blocking;

  @override
  Widget build(BuildContext context) {
    final site = blocking.site;
    final on = blocking.on;
    final count = blocking.blocked;
    final tooltip = site == null
        ? 'Ad blocking'
        : on
        ? 'Ad blocking on for $site: $count blocked. Press to turn off.'
        : 'Ad blocking off for $site. Press to turn on.';
    return IconButton(
      tooltip: tooltip,
      onPressed: site == null ? null : blocking.toggle,
      icon: Badge(
        isLabelVisible: on && count > 0,
        label: Text(count > 99 ? '99+' : '$count'),
        child: Icon(on ? Icons.shield : Icons.shield_outlined),
      ),
    );
  }
}
