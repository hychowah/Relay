// The shown tab as a pill, which the phone's bar and the desktop bar both
// show, and the VPN mark they share.
import 'package:flutter/gestures.dart';
import 'package:material_ui/material_ui.dart';

import 'browser_route.dart';
import 'page_surface.dart';
import 'tab_icon.dart';
import 'toolbar_search_input.dart';
import 'workspace.dart';

/// A tab's reload as its pill shows it.
enum ReloadState { none, reloading, failed }

/// The shown [tab] as a pill: its icon, title and, for a Browser tab, its
/// site, then [badge]; [end] at its right end, whose buttons take their own
/// clicks. A click elsewhere runs [onTap]; [tooltip] shows over the icon,
/// text and badge, except on a long press when [onReload] takes it. With no
/// tab, the search's icon and hint. It fills the height its parent gives.
class TabPill extends StatelessWidget {
  const TabPill(
    this.tab, {
    super.key,
    required this.onTap,
    required this.tooltip,
    this.onReload,
    this.reload = ReloadState.none,
    this.badge,
    this.end,
  });
  final WorkspaceTab? tab;
  final VoidCallback onTap;

  /// Phone only. Holding the pill reloads: after a moment it fills from its
  /// start and its icon becomes a reload arrow, full at the long press, which
  /// runs this. A tap never fills it; sliding off cancels.
  final VoidCallback? onReload;

  /// The tab's reload: a small spinner and "Reloading" (with the site, for a
  /// Browser tab) while it runs; an error icon and "Didn't reload" in the
  /// error colour after it failed.
  final ReloadState reload;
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
    final onReload = this.onReload;
    final muted = TextStyle(fontSize: 11, color: colors.onSurfaceVariant);
    Widget content(bool holding) {
      final (Widget icon, String? note, TextStyle noteStyle) = switch (reload) {
        _ when holding => (
          Icon(Icons.refresh, size: 18, color: colors.primary),
          'Hold to reload',
          muted,
        ),
        ReloadState.reloading => (
          const SizedBox.square(
            dimension: 16,
            child: CircularProgressIndicator(
              strokeWidth: 2,
              semanticsLabel: 'Reloading',
            ),
          ),
          site == null || site.isEmpty ? 'Reloading…' : 'Reloading · $site',
          muted,
        ),
        ReloadState.failed => (
          Icon(Icons.error_outline, size: 18, color: colors.error),
          "Didn't reload",
          muted.copyWith(color: colors.error),
        ),
        ReloadState.none => (
          tab == null
              ? Icon(Icons.search, size: 18, color: colors.onSurfaceVariant)
              : TabIcon(tab, size: 18),
          site == null || site.isEmpty ? null : site,
          muted,
        ),
      };
      return InkWell(
        onTap: onTap,
        child: Padding(
          padding: EdgeInsets.only(left: 14, right: end == null ? 14 : 8),
          child: Row(
            children: [
              icon,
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
                    if (note != null)
                      Text(
                        note,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: noteStyle,
                      ),
                  ],
                ),
              ),
              if (badge case final badge?) ...[const SizedBox(width: 8), badge],
            ],
          ),
        ),
      );
    }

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
              triggerMode: onReload == null ? null : TooltipTriggerMode.manual,
              child: onReload == null
                  ? content(false)
                  : _Hold(onReload: onReload, builder: content),
            ),
          ),
          if (end != null) ...[Center(child: end), const SizedBox(width: 4)],
        ],
      ),
    );
  }
}

/// The pill's hold: a tint that fills it from its start, beginning a moment
/// after the press so a tap never shows it, and full at the long press.
class _Hold extends StatefulWidget {
  const _Hold({required this.onReload, required this.builder});
  final VoidCallback onReload;

  /// The pill's content, told whether the fill shows.
  final Widget Function(bool holding) builder;

  @override
  State<_Hold> createState() => _HoldState();
}

class _HoldState extends State<_Hold> with SingleTickerProviderStateMixin {
  late final _press = AnimationController(
    vsync: this,
    duration: kLongPressTimeout,
    // Kept whole with reduced motion, which would otherwise shorten it so
    // much that a tap shows the fill.
    animationBehavior: AnimationBehavior.preserve,
  );
  late final _fill = CurvedAnimation(
    parent: _press,
    curve: const Interval(.3, 1),
  );

  @override
  void dispose() {
    _fill.dispose();
    _press.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final tint = Theme.of(context).colorScheme.primary.withValues(alpha: .25);
    final still = MediaQuery.disableAnimationsOf(context);
    return GestureDetector(
      onLongPressDown: (_) => _press.forward(from: 0),
      onLongPressCancel: _press.reset,
      onLongPress: () {
        _press.reset();
        Feedback.forLongPress(context);
        widget.onReload();
      },
      child: AnimatedBuilder(
        animation: _fill,
        builder: (context, _) {
          final holding = _fill.value > 0;
          return Stack(
            fit: StackFit.expand,
            children: [
              FractionallySizedBox(
                alignment: Alignment.centerLeft,
                // With reduced motion the fill shows whole, without growing.
                widthFactor: still ? (holding ? 1 : 0) : _fill.value,
                child: ColoredBox(color: tint),
              ),
              widget.builder(holding),
            ],
          );
        },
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
