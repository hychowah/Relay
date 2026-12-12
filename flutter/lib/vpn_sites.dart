import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'browser_route.dart';
import 'relay_api.dart';
import 'rule_set.dart';
import 'workspace_dialogs.dart';
import 'workspace_style.dart';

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

/// Workspace menu → VPN sites: adds and removes the listed sites.
class VpnSitesDialog extends StatefulWidget {
  const VpnSitesDialog({super.key, required this.sites});
  final VpnSites sites;
  @override
  State<VpnSitesDialog> createState() => _VpnSitesDialogState();
}

class _VpnSitesDialogState extends State<VpnSitesDialog> {
  final site = TextEditingController();
  String? error;
  bool saving = false;

  @override
  void initState() {
    super.initState();
    _change(widget.sites.refresh);
  }

  @override
  void dispose() {
    site.dispose();
    super.dispose();
  }

  Future<bool> _change(Future<void> Function() change) async {
    setState(() {
      saving = true;
      error = null;
    });
    try {
      await change();
      return true;
    } catch (e) {
      if (mounted) setState(() => error = e.toString());
      return false;
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  Future<void> _add() async {
    final typed = site.text.trim();
    if (typed.isEmpty) return;
    if (await _change(() => widget.sites.add(typed))) site.clear();
  }

  @override
  Widget build(BuildContext context) => WorkspaceDialog(
    title: 'VPN sites',
    child: ListenableBuilder(
      listenable: widget.sites,
      builder: (context, _) => Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        spacing: 14,
        children: [
          const Text(
            'A tab switches to VPN before it opens one of these sites or '
            'their subdomains, by a typed address, a link or the agent. The '
            'list is the same on all your devices.',
          ),
          Row(
            spacing: 10,
            children: [
              Expanded(
                child: TextField(
                  controller: site,
                  autocorrect: false,
                  enableSuggestions: false,
                  decoration: const InputDecoration(
                    labelText: 'Website',
                    hintText: 'example.com',
                  ),
                  onSubmitted: (_) => _add(),
                ),
              ),
              FilledButton(
                onPressed: saving ? null : _add,
                child: const Text('Add'),
              ),
            ],
          ),
          if (error != null)
            Text(
              error!,
              style: TextStyle(color: Theme.of(context).colorScheme.error),
            ),
          if (widget.sites.sites.isEmpty) const Text('No sites are listed.'),
          for (final listed in widget.sites.sites)
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: const Icon(Icons.vpn_lock_outlined),
              title: Text(listed),
              trailing: ConfirmDeleteButton(
                tooltip: 'Stop using VPN for this site',
                label: 'Remove',
                onConfirmed: saving
                    ? null
                    : () => _change(() => widget.sites.remove(listed)),
              ),
            ),
        ],
      ),
    ),
  );
}
