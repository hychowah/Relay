// The shown tab as a pill, which the phone's bar and the desktop bar both
// show, and the VPN mark they share.
import 'package:material_ui/material_ui.dart';

import 'browser_route.dart';
import 'page_surface.dart';
import 'tab_icon.dart';
import 'toolbar_search_input.dart';
import 'workspace.dart';

/// The shown [tab] as a pill: its icon, title and, for a Browser tab, its
/// site, then [badge]; [end] at its right end, whose buttons take their own
/// clicks. A click elsewhere runs [onTap], and a long press [onLongPress];
/// [tooltip] shows over the icon, text and badge, except on a long press
/// when [onLongPress] takes it. With no tab, the search's icon and hint. It
/// fills the height its parent gives.
class TabPill extends StatelessWidget {
  const TabPill(
    this.tab, {
    super.key,
    required this.onTap,
    required this.tooltip,
    this.onLongPress,
    this.badge,
    this.end,
  });
  final WorkspaceTab? tab;
  final VoidCallback onTap;
  final VoidCallback? onLongPress;
  final String tooltip;
  final Widget? badge, end;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final tab = this.tab;
    final address = tab != null && tab.isBrowser ? tab.address : null;
    final site = address == null || address == 'about:blank'
        ? null
        : Uri.tryParse(address)?.host;
    final end = this.end;
    return Material(
      color: colors.surfaceContainerHigh,
      shape: const StadiumBorder(),
      clipBehavior: Clip.antiAlias,
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Expanded(
            child: Tooltip(
              message: tooltip,
              triggerMode: onLongPress == null
                  ? null
                  : TooltipTriggerMode.manual,
              child: InkWell(
                onTap: onTap,
                onLongPress: onLongPress,
                child: Padding(
                  padding: EdgeInsets.only(
                    left: 14,
                    right: end == null ? 14 : 8,
                  ),
                  child: Row(
                    children: [
                      if (tab == null)
                        Icon(
                          Icons.search,
                          size: 18,
                          color: colors.onSurfaceVariant,
                        )
                      else
                        TabIcon(tab, size: 18),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Column(
                          mainAxisAlignment: MainAxisAlignment.center,
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              tab?.title ?? toolbarSearchHint,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: const TextStyle(fontSize: 13),
                            ),
                            if (site != null && site.isNotEmpty)
                              Text(
                                site,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontSize: 11,
                                  color: colors.onSurfaceVariant,
                                ),
                              ),
                          ],
                        ),
                      ),
                      if (badge case final badge?) ...[
                        const SizedBox(width: 8),
                        badge,
                      ],
                    ],
                  ),
                ),
              ),
            ),
          ),
          if (end != null) ...[Center(child: end), const SizedBox(width: 4)],
        ],
      ),
    );
  }
}

/// The filled "VPN" mark of a tab that goes through the VPN.
class VpnTag extends StatelessWidget {
  const VpnTag({super.key});

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return DecoratedBox(
      decoration: BoxDecoration(
        color: colors.primary,
        borderRadius: BorderRadius.circular(6),
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
        child: Text(
          'VPN',
          style: TextStyle(
            fontSize: 10,
            fontWeight: FontWeight.w700,
            color: colors.onPrimary,
          ),
        ),
      ),
    );
  }
}

/// Whether the VPN switch turns [tab]'s route: a Browser tab, not a local
/// one, where VPN tabs work.
bool vpnSwitchable(WorkspaceTab tab) =>
    tab.isBrowser && vpnTabsOpen && tab.route != BrowserRoute.local;
