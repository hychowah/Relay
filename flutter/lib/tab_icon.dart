import 'package:flutter/foundation.dart';
import 'package:material_ui/material_ui.dart';

import 'page_surface.dart';
import 'split_layout.dart';
import 'workspace.dart';

/// The icon that stands for [tab] wherever it is listed: a Browser tab's site
/// icon once loaded, else the globe; an app's own icon, else the grid; a new
/// tab's plus. A VPN tab carries a small lock in its corner where
/// [vpnTabsOpen]; elsewhere a VPN tab loads as a normal one. A site or app
/// icon keeps its own colours; the others follow [selected].
class TabIcon extends StatelessWidget {
  const TabIcon(
    this.tab, {
    super.key,
    required this.size,
    this.selected = false,
  });
  final WorkspaceTab tab;
  final double size;
  final bool selected;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final icon = OwnIcon(
      tab.icon,
      size: size,
      color: selected ? colors.primary : colors.onSurfaceVariant,
      fallback: tab.isBrowser
          ? Icons.language
          : tab.appId == null
          ? Icons.add
          : Icons.grid_view_rounded,
    );
    if (!tab.isBrowser || !tab.vpn || !vpnTabsOpen) {
      return icon;
    }
    // The lock keeps its colour on a tab that is not selected, so the mode
    // stands out.
    return SizedBox.square(
      dimension: size,
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          icon,
          Positioned(
            right: -3,
            bottom: -3,
            child: DecoratedBox(
              decoration: BoxDecoration(
                color: colors.surface,
                shape: BoxShape.circle,
              ),
              child: Padding(
                padding: const EdgeInsets.all(1),
                child: Icon(
                  Icons.lock,
                  size: size * .55,
                  color: colors.primary,
                  semanticLabel: 'VPN',
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// [image], a site or app icon in its own colours, or [fallback] in [color]
/// while there is none or it cannot be drawn.
class OwnIcon extends StatelessWidget {
  const OwnIcon(
    this.image, {
    super.key,
    required this.size,
    required this.color,
    required this.fallback,
  });
  final Uint8List? image;
  final double size;
  final Color color;
  final IconData fallback;

  @override
  Widget build(BuildContext context) {
    final symbol = Icon(fallback, size: size, color: color);
    return switch (image) {
      final image? => Image.memory(
        image,
        width: size,
        height: size,
        filterQuality: FilterQuality.medium,
        gaplessPlayback: true,
        errorBuilder: (_, _, _) => symbol,
      ),
      null => symbol,
    };
  }
}

/// A small drawing of a split tab's panes as they are arranged, with the pane
/// selected last filled in.
class SplitMap extends StatelessWidget {
  const SplitMap(this.split, {super.key, required this.color});
  final SplitTab split;
  final Color color;

  Widget _draw(SplitLayout layout) => switch (layout) {
    SplitPane(:final tab) => DecoratedBox(
      key: ValueKey('split-map-${tab.id}'),
      decoration: BoxDecoration(
        color: tab == split.focus ? color : null,
        border: Border.all(color: color),
        borderRadius: BorderRadius.circular(1.5),
      ),
    ),
    SplitBranch(:final axis, :final first, :final second, :final fraction) =>
      Flex(
        direction: axis,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Expanded(
            flex: (fraction * 100).round().clamp(1, 99),
            child: _draw(first),
          ),
          const SizedBox.square(dimension: 1.5),
          Expanded(
            flex: 100 - (fraction * 100).round().clamp(1, 99),
            child: _draw(second),
          ),
        ],
      ),
  };

  @override
  Widget build(BuildContext context) => Semantics(
    label: 'Split of ${split.layout.tabs.length} tabs',
    child: SizedBox(width: 20, height: 14, child: _draw(split.layout)),
  );
}
