import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'browser_route.dart';
import '../relay_api.dart';
import 'rule_set.dart';

/// The sites whose pages open in VPN tabs, with their subdomains: one list
/// for every device, kept by the Relay backend, which checks each site and
/// puts it in its one form. A device keeps the list it last received and uses
/// it until the backend answers, and keeps it when the backend cannot.
class VpnSites extends ChangeNotifier {
  VpnSites(this._api, this._prefs)
    : sites = _prefs.getStringList(_savedKey) ?? const [];

  static const _savedKey = 'vpnSites';
  final RelayApi _api;
  final SharedPreferences _prefs;
  List<String> sites;

  Future<void> refresh() async {
    try {
      _set(await _api.vpnSites());
    } catch (_) {
      // The list held now stays.
    }
  }

  /// Adds the site [text] names; throws the backend's sentence when it names
  /// none.
  Future<void> add(String text) async => _set(await _api.addVpnSite(text));
  Future<void> remove(String site) async =>
      _set(await _api.removeVpnSite(site));

  void _set(List<String> next) {
    sites = next;
    unawaited(_prefs.setStringList(_savedKey, next));
    notifyListeners();
  }

  /// Whether [url]'s host is a listed site or under one.
  bool covers(Uri url) => _siteOf(url) != null;

  String? _siteOf(Uri url) {
    final host = url.host.toLowerCase().replaceFirst(RegExp(r'\.$'), '');
    return sites.where((site) => onSite(host, site)).firstOrNull;
  }

  /// The gate of one normal Browser page; [leave] moves its tab to VPN at a
  /// load the gate stopped.
  VpnSiteGate gate(void Function(String url) leave) =>
      VpnSiteGate._(this, leave);
}

/// What a normal Browser page asks before each main-frame load. A load the
/// page starts itself (a link, a redirect, a form, Back) that enters a listed
/// site from anywhere else is stopped before its request leaves, and the tab
/// moves to VPN there. Loads within the site the page is on pass, so a tab the
/// user switched off VPN on a listed site stays off while it browses that
/// site.
class VpnSiteGate {
  VpnSiteGate._(this._sites, this._leave);
  final VpnSites _sites;
  final void Function(String url) _leave;
  // The listed site the page is on, if any.
  String? _site;
  bool _left = false;

  /// Relay itself loads [url], which never moves the tab; it becomes the
  /// site the page is on.
  void loading(String url) => _site = _listed(url);

  /// Whether loading [url] would enter a listed site from anywhere else. It
  /// changes nothing: the workspace asks before the agent loads an address.
  bool enters(String url) {
    final site = _listed(url);
    return site != null && site != _site;
  }

  /// Whether the page must not load [url]. Once a load has left, every later
  /// web load is stopped too, until the tab's new page replaces this one;
  /// other addresses, such as the blank page a closed page loads, pass.
  bool leaves(String url) {
    final target = Uri.tryParse(url);
    if (target == null ||
        !(target.isScheme('http') || target.isScheme('https'))) {
      return false;
    }
    if (_left) return true;
    if (!enters(url)) {
      _site = _listed(url);
      return false;
    }
    _left = true;
    // After the page has answered its own check.
    Timer.run(() => _leave(url));
    return true;
  }

  // Only an address a VPN tab could load counts, so a shared file stays.
  String? _listed(String url) => switch (Uri.tryParse(url)) {
    final target?
        when BrowserRoute.of(target, vpn: true, local: false) ==
            BrowserRoute.vpn =>
      _sites._siteOf(target),
    _ => null,
  };
}
