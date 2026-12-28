import 'package:material_ui/material_ui.dart';

import 'pages/pages.dart';
import 'workspace_dialogs.dart';
import 'workspace_style.dart';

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
