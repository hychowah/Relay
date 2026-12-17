import 'dart:io' show Platform;

import 'package:material_ui/material_ui.dart';

import 'browser_ad_block.dart';
import 'browser_route.dart';
import 'page_surface.dart';
import 'workspace.dart';

/// A Browser tab's bar, at the top of its own pane: its buttons, and its
/// tab's address as text, which [onAddress] opens for editing in the
/// toolbar's search. Only the selected tab's bar takes input:
/// another pane's tint takes the first click and selects that pane, so these
/// buttons always act on the selected tab. A narrow pane's bar leaves out
/// the PDF zoom, which a pinch does, and the VPN button's label.
class BrowserBar extends StatelessWidget {
  const BrowserBar(
    this.workspace,
    this.tab, {
    super.key,
    required this.onAddress,
  });

  /// The height of a Browser tab's bar beside its page. It is fixed, so a page
  /// keeps its size whichever pane is selected.
  static const height = 46.0;

  final Workspace workspace;
  final WorkspaceTab tab;
  final VoidCallback onAddress;
  Workspace get w => workspace;

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, size) => ClipRect(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10),
        child: Row(children: _barControls(context, wide: size.maxWidth >= 480)),
      ),
    ),
  );

  List<Widget> _barControls(BuildContext context, {required bool wide}) {
    final browser = tab.page?.browser;
    return [
      IconButton(
        tooltip: 'Back',
        onPressed: browser?.canGoBack == true
            ? () => w.browserAction('back')
            : null,
        icon: const Icon(Icons.arrow_back),
      ),
      IconButton(
        tooltip: 'Forward',
        onPressed: browser?.canGoForward == true
            ? () => w.browserAction('forward')
            : null,
        icon: const Icon(Icons.arrow_forward),
      ),
      IconButton(
        tooltip: 'Reload',
        onPressed: () => w.browserAction('reload'),
        icon: const Icon(Icons.refresh),
      ),
      if (vpnSwitchable(tab)) _vpnSwitch(tab, label: wide),
      Expanded(child: _address(context)),
      if (browser?.blocking case final blocking?) AdBlockShield(blocking),
      ..._readingControls(tab, zoom: wide),
    ];
  }

  /// The tab's address as text, which a click opens for editing.
  Widget _address(BuildContext context) {
    final url = tab.address;
    return InkWell(
      onTap: onAddress,
      borderRadius: BorderRadius.circular(8),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        child: Text(
          url == null || url == 'about:blank' ? '' : url,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: TextStyle(
            color: Theme.of(context).colorScheme.onSurfaceVariant,
          ),
        ),
      ),
    );
  }

  /// A quiet icon while the tab uses the device's own network,
  /// a filled "VPN" button while it goes through NordVPN in WSL; without its
  /// label in a narrow bar.
  Widget _vpnSwitch(WorkspaceTab tab, {required bool label}) {
    final on = tab.vpn;
    final tooltip = on
        ? 'VPN on: through NordVPN in WSL'
        : Platform.isWindows
        ? "VPN off: Windows' own network"
        : "VPN off: the Mac's own network";
    if (!on) {
      return IconButton(
        tooltip: tooltip,
        onPressed: w.toggleVpn,
        icon: const Icon(Icons.vpn_lock_outlined),
      );
    }
    if (!label) {
      return IconButton.filled(
        tooltip: tooltip,
        onPressed: w.toggleVpn,
        icon: const Icon(Icons.vpn_lock),
      );
    }
    return Tooltip(
      message: tooltip,
      child: FilledButton.icon(
        onPressed: w.toggleVpn,
        icon: const Icon(Icons.vpn_lock, size: 18),
        label: const Text('VPN'),
        style: FilledButton.styleFrom(
          visualDensity: VisualDensity.compact,
          padding: const EdgeInsets.symmetric(horizontal: 10),
        ),
      ),
    );
  }

  /// Desktop only. Zoom for a PDF, which shows in the Mac's own PDF viewer,
  /// and Highlight for the text selected on any page of a Browser tab.
  List<Widget> _readingControls(WorkspaceTab tab, {required bool zoom}) {
    final browser = tab.page?.browser;
    final selection = tab.page?.context?['selection'];
    final selected = selection is String && selection.isNotEmpty;
    return [
      if (zoom && browser?.pdf == true) ...[
        IconButton(
          tooltip: 'Zoom out',
          onPressed: () => w.browserAction('zoomOut'),
          icon: const Icon(Icons.zoom_out),
        ),
        IconButton(
          tooltip: 'Zoom in',
          onPressed: () => w.browserAction('zoomIn'),
          icon: const Icon(Icons.zoom_in),
        ),
        IconButton(
          tooltip: 'Fit to width',
          onPressed: () => w.browserAction('zoomFit'),
          icon: const Icon(Icons.fit_screen),
        ),
      ],
      if (browser?.canHighlight == true)
        IconButton(
          tooltip: selected
              ? 'Highlight the selected text'
              : 'Select text on the page to highlight it',
          onPressed: selected ? () => w.browserAction('highlight') : null,
          icon: const Icon(Icons.border_color),
        ),
    ];
  }
}

/// Whether the VPN switch turns [tab]'s route: a Browser tab, not a local
/// one, where VPN tabs work.
bool vpnSwitchable(WorkspaceTab tab) =>
    tab.isBrowser && vpnTabsOpen && tab.route != BrowserRoute.local;
