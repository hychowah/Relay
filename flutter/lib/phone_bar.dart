// Android only. The phone's one bar below the page, in the right thumb's
// reach, with the tab list and Tools sheets it opens.
import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'chat_dock.dart';
import 'page_surface.dart';
import 'previous_tab.dart';
import 'tab_icon.dart';
import 'tab_overflow.dart';
import 'tab_pill.dart';
import 'tab_search_box.dart';
import 'toolbar_search.dart';
import 'toolbar_search_input.dart';
import 'workspace.dart';
import 'workspace_menu.dart';
import 'workspace_style.dart';

/// The phone's one bar below the page, in place of the desktop's top bar:
/// the shown tab as a pill that opens [search] with its address, then the
/// tab shown before it, which one tap shows again, then Tabs (the tab list),
/// Chat and Tools (the page's own actions and the workspace menu). While the
/// search is open the bar is its field, with a New tab toggle in place of
/// Ctrl. Every list it opens reads from the bottom up, so the likeliest pick
/// sits nearest the thumb.
class PhoneBar extends StatelessWidget {
  const PhoneBar(
    this.workspace,
    this.layout,
    this.search,
    this.actions, {
    super.key,
    required this.menu,
    required this.previous,
  });

  static const height = 60.0;

  final Workspace workspace;
  final ChatLayout layout;
  final ToolbarSearch search;
  final ShellActions actions;
  final WorkspaceMenuItems menu;

  /// The order tabs were shown in, which the tab list and the previous-tab
  /// button follow.
  final PreviousTab previous;
  Workspace get w => workspace;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Container(
      height: height,
      padding: const EdgeInsets.only(left: 8, right: 4),
      decoration: BoxDecoration(
        color: colors.surfaceContainerHighest,
        border: Border(top: BorderSide(color: colors.outline)),
      ),
      child: ListenableBuilder(
        listenable: search,
        builder: (context, _) => Row(
          children: search.isOpen
              ? [
                  Expanded(child: ToolbarSearchInput(search)),
                  const SizedBox(width: 6),
                  _newTabToggle(),
                ]
              : [
                  Expanded(child: _pill(context)),
                  _PreviousTabButton(previous.before, actions.showTab),
                  const SizedBox(width: 4),
                  IconButton(
                    tooltip: 'Tabs',
                    onPressed: () => _sheet(context, _tabList),
                    icon: TabCount(w.tabs.length),
                  ),
                  IconButton(
                    tooltip: 'Toggle chat',
                    onPressed: actions.toggleChat,
                    icon: Icon(
                      Icons.chat_bubble_outline_rounded,
                      color: layout.open
                          ? colors.primary
                          : colors.onSurfaceVariant,
                    ),
                  ),
                  IconButton(
                    tooltip: 'Tools',
                    onPressed: () => _tools(context),
                    icon: Badge(
                      isLabelVisible: w.recorder.recording,
                      child: const Icon(Icons.more_vert),
                    ),
                  ),
                ],
        ),
      ),
    );
  }

  /// The shown tab, with a VPN tag while it goes through the VPN. A tap
  /// opens the search with its address selected, so typing replaces it; a
  /// long press reloads the page, an app tab's too. Another tab's pill
  /// slides in from the right, where the previous-tab button sits, over the
  /// old one fading out.
  Widget _pill(BuildContext context) {
    final tab = w.active;
    return SizedBox(
      height: 46,
      child: AnimatedSwitcher(
        duration: _motion(context, const Duration(milliseconds: 260)),
        switchInCurve: Curves.easeOutCubic,
        switchOutCurve: Curves.easeInCubic,
        layoutBuilder: (shown, leaving) =>
            Stack(fit: StackFit.expand, children: [...leaving, ?shown]),
        transitionBuilder: (child, animation) {
          final fade = FadeTransition(opacity: animation, child: child);
          if (child.key != ObjectKey(tab)) return fade;
          return SlideTransition(
            position: Tween(
              begin: const Offset(.08, 0),
              end: Offset.zero,
            ).animate(animation),
            child: fade,
          );
        },
        child: TabPill(
          key: ObjectKey(tab),
          tab,
          onTap: search.editAddress,
          onLongPress: w.reload,
          tooltip: toolbarSearchHint,
          badge: tab != null && tab.vpn && vpnTabsOpen ? const VpnTag() : null,
        ),
      ),
    );
  }

  /// Opens a pick in a new tab while on, as Ctrl does on the desktop. It
  /// sits in the field's tap region and never takes focus: a tap elsewhere
  /// takes the keyboard from the field, which closes the search.
  Widget _newTabToggle() => TextFieldTapRegion(
    child: ExcludeFocus(
      child: FilterChip(
        selected: search.newTab,
        onSelected: (_) => search.toggleNewTab(),
        avatar: const Icon(Icons.open_in_new, size: 16),
        showCheckmark: false,
        label: const Text('New tab'),
      ),
    ),
  );

  /// The open tabs by last use, the shown one at the bottom and the one
  /// before it just above, each with Close, the shown one too; at the foot,
  /// the search and a new tab. A pick is the work the sheet hands back.
  Widget _tabList(BuildContext context) {
    void choose(VoidCallback work) => Navigator.pop(context, work);
    return ListenableBuilder(
      listenable: w,
      builder: (context, _) {
        final shown = w.active;
        return Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Flexible(
              child: SingleChildScrollView(
                reverse: true,
                padding: const EdgeInsets.symmetric(horizontal: 8),
                child: Column(
                  children: [
                    for (final tab in previous.byLastUse.reversed)
                      TabResultTile(
                        tab,
                        selected: tab == shown,
                        onTap: () => choose(() => actions.showTab(tab)),
                        trailing: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            if (tab == shown) const Text('Shown'),
                            IconButton(
                              tooltip: 'Close ${tab.title}',
                              icon: const Icon(Icons.close, size: 18),
                              onPressed: () => w.closeTab(tab),
                            ),
                          ],
                        ),
                      ),
                  ],
                ),
              ),
            ),
            const Divider(height: 9),
            Padding(
              padding: const EdgeInsets.fromLTRB(8, 4, 4, 8),
              child: Row(
                children: [
                  Expanded(
                    child: Material(
                      color: Theme.of(context).colorScheme.surfaceContainerHigh,
                      shape: const StadiumBorder(),
                      clipBehavior: Clip.antiAlias,
                      child: InkWell(
                        onTap: () => choose(search.open),
                        child: const SizedBox(
                          height: 46,
                          child: Padding(
                            padding: EdgeInsets.symmetric(horizontal: 14),
                            child: Row(
                              children: [
                                Icon(Icons.search, size: 18),
                                SizedBox(width: 10),
                                Flexible(
                                  child: Text(
                                    'Search tabs and pages',
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
                  IconButton(
                    tooltip: 'New tab',
                    onPressed: () => choose(actions.newTab),
                    icon: const Icon(Icons.add),
                  ),
                ],
              ),
            ),
          ],
        );
      },
    );
  }

  /// The workspace menu read from the bottom up, and at the foot the shown
  /// tab's own actions as large buttons: Record, Back, Forward, VPN and
  /// Reload, those that do not apply to the tab turned off.
  Future<void> _tools(BuildContext context) async {
    menu.opened();
    // The foot follows the tab and the recording while the sheet is open, as
    // a page that finishes loading can go back.
    await _sheet(
      context,
      (context) => ListenableBuilder(
        listenable: Listenable.merge([w, w.recorder]),
        builder: (context, _) => _toolsSheet(context),
      ),
    );
    menu.closed();
  }

  /// The Tools sheet as the workspace and the recording stand now.
  Widget _toolsSheet(BuildContext context) {
    void choose(VoidCallback work) => Navigator.pop(context, work);
    final tab = w.active;
    final browser = tab?.page?.browser;
    Widget button(
      String label,
      IconData icon,
      VoidCallback? work, {
      bool on = false,
    }) {
      final make = on ? FilledButton.new : FilledButton.tonal;
      return Expanded(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 3),
          child: make(
            onPressed: work == null ? null : () => choose(work),
            style: FilledButton.styleFrom(
              minimumSize: const Size(0, 64),
              padding: EdgeInsets.zero,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(14),
              ),
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(icon, size: 20),
                const SizedBox(height: 4),
                Text(label, style: const TextStyle(fontSize: 11)),
              ],
            ),
          ),
        ),
      );
    }

    final groups = menu.groups(choose: choose);
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Flexible(
          child: SingleChildScrollView(
            reverse: true,
            padding: const EdgeInsets.symmetric(horizontal: 8),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                for (final (index, group) in groups.reversed.indexed) ...[
                  if (index > 0) const Divider(height: 9),
                  if (group.label case final label?) MenuLabel(label),
                  ...group.items.reversed,
                ],
              ],
            ),
          ),
        ),
        const Divider(height: 9),
        Padding(
          padding: const EdgeInsets.fromLTRB(7, 4, 7, 10),
          child: Row(
            children: [
              button(
                w.recorder.recording ? 'Stop' : 'Record',
                Icons.fiber_manual_record_outlined,
                () => actions.run(WorkspaceAction.record),
                on: w.recorder.recording,
              ),
              button(
                'Back',
                Icons.arrow_back,
                browser?.canGoBack == true
                    ? () => w.browserAction('back')
                    : null,
              ),
              button(
                'Forward',
                Icons.arrow_forward,
                browser?.canGoForward == true
                    ? () => w.browserAction('forward')
                    : null,
              ),
              button(
                'VPN',
                Icons.vpn_lock_outlined,
                tab != null && vpnSwitchable(tab) ? w.toggleVpn : null,
                on: tab?.vpn == true,
              ),
              // As holding the pill does; a new tab has no page to reload.
              button(
                'Reload',
                Icons.refresh,
                tab == null || (tab.page == null && tab.unloaded == null)
                    ? null
                    : w.reload,
              ),
            ],
          ),
        ),
      ],
    );
  }

  /// Shows a sheet from [builder] and, once it has slid away, runs the work
  /// it handed back, so a dialog or a bug report's picture never has the
  /// sheet over it.
  Future<void> _sheet(BuildContext context, WidgetBuilder builder) async {
    final route = ModalBottomSheetRoute<VoidCallback>(
      builder: builder,
      isScrollControlled: true,
      showDragHandle: true,
      useSafeArea: true,
    );
    final work = await Navigator.of(context).push(route);
    await route.completed;
    work?.call();
  }
}

/// [duration], or none where the phone asks for less motion.
Duration _motion(BuildContext context, Duration duration) =>
    MediaQuery.disableAnimationsOf(context) ? Duration.zero : duration;

/// The tab shown before the shown one, as its own icon with a small swap
/// mark, so the button says where it goes; a tap shows it, and a second tap
/// flips back. It grows out of the bar's gap once there is such a tab and
/// shrinks away when there is none, and its icon turns over like a coin
/// when the tab it stands for changes.
class _PreviousTabButton extends StatelessWidget {
  const _PreviousTabButton(this.tab, this.show);

  final WorkspaceTab? tab;
  final ValueChanged<WorkspaceTab> show;

  @override
  Widget build(BuildContext context) {
    final tab = this.tab;
    return AnimatedSwitcher(
      duration: _motion(context, const Duration(milliseconds: 240)),
      switchInCurve: Curves.easeOutCubic,
      switchOutCurve: Curves.easeInCubic,
      transitionBuilder: (child, animation) => SizeTransition(
        axis: Axis.horizontal,
        sizeFactor: animation,
        child: FadeTransition(
          opacity: animation,
          child: ScaleTransition(scale: animation, child: child),
        ),
      ),
      child: tab == null
          ? const SizedBox(key: ValueKey('none'), height: 48)
          : Padding(
              key: const ValueKey('button'),
              padding: const EdgeInsets.only(left: 4),
              child: IconButton(
                tooltip: 'Back to ${tab.title}',
                onPressed: () {
                  HapticFeedback.selectionClick();
                  show(tab);
                },
                icon: _swapMark(context, _flip(context, tab)),
              ),
            ),
    );
  }

  /// [tab]'s icon, turning over like a coin from the last one shown: the old
  /// face turns edge-on, then the new face turns in from the other side.
  Widget _flip(BuildContext context, WorkspaceTab tab) => AnimatedSwitcher(
    duration: _motion(context, const Duration(milliseconds: 360)),
    transitionBuilder: (child, animation) {
      final coming = child.key == ObjectKey(tab);
      final half = CurvedAnimation(
        parent: animation,
        curve: const Interval(.5, 1, curve: Curves.easeOutCubic),
      );
      return AnimatedBuilder(
        animation: half,
        child: child,
        builder: (context, child) => Transform(
          alignment: Alignment.center,
          transform: Matrix4.identity()
            ..setEntry(3, 2, .002)
            ..rotateY((1 - half.value) * math.pi / 2 * (coming ? -1 : 1)),
          child: Opacity(opacity: half.value == 0 ? 0 : 1, child: child),
        ),
      );
    },
    child: TabIcon(key: ObjectKey(tab), tab, size: 22),
  );

  /// [icon] with the small swap mark in its corner, which says the button
  /// switches tabs rather than standing for one.
  Widget _swapMark(BuildContext context, Widget icon) {
    final colors = Theme.of(context).colorScheme;
    return SizedBox.square(
      dimension: 26,
      child: Stack(
        clipBehavior: Clip.none,
        alignment: Alignment.center,
        children: [
          icon,
          Positioned(
            right: -5,
            bottom: -5,
            child: Container(
              padding: const EdgeInsets.all(1.5),
              decoration: BoxDecoration(
                color: colors.primary,
                shape: BoxShape.circle,
                border: Border.all(
                  color: colors.surfaceContainerHighest,
                  width: 1.5,
                ),
              ),
              child: Icon(
                Icons.swap_horiz_rounded,
                size: 11,
                color: colors.onPrimary,
              ),
            ),
          ),
        ],
      ),
    );
  }
}
