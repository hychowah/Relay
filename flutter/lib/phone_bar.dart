// Android only. The phone's one bar below the page, in the right thumb's
// reach, with the tab list and Tools sheets it opens.
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'chat_dock.dart';
import 'page_surface.dart';
import 'phone_reload.dart';
import 'phone_tab_list.dart';
import 'phone_tools_sheet.dart';
import 'previous_tab.dart';
import 'tab_icon.dart';
import 'tab_overflow.dart';
import 'tab_pill.dart';
import 'toolbar_search.dart';
import 'toolbar_search_input.dart';
import 'workspace.dart';
import 'workspace_menu.dart';

/// The phone's one bar below the page, in place of the desktop's top bar:
/// the shown tab as a pill that opens [search] with its address, then the
/// tab shown before it, which one tap shows again, then Tabs (the tab list),
/// Chat and Tools (the page's own actions and the workspace menu). While the
/// search is open the bar is its field, with a Copy button at its end and a
/// New tab toggle in place of Ctrl. Every sheet it opens puts the
/// likeliest pick at the bottom, nearest the thumb.
class PhoneBar extends StatelessWidget {
  const PhoneBar(
    this.workspace,
    this.layout,
    this.search,
    this.actions, {
    super.key,
    required this.menu,
    required this.previous,
    required this.reload,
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

  /// Every reload the bar asks for, and what it shows while one runs.
  final PhoneReload reload;
  Workspace get w => workspace;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final tab = w.active;
    final bar = Container(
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
                  Expanded(child: ToolbarSearchInput(search, copyButton: true)),
                  const SizedBox(width: 6),
                  _newTabToggle(),
                ]
              : [
                  Expanded(child: _pill(context)),
                  _PreviousTabButton(previous.before, actions.showTab),
                  const SizedBox(width: 4),
                  IconButton(
                    tooltip: 'Tabs',
                    onPressed: () => _sheet(
                      context,
                      (_) => TabListSheet(w, actions, search, previous),
                    ),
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
    if (tab == null) return bar;
    return Stack(
      children: [
        bar,
        Positioned(
          left: 0,
          right: 0,
          top: 0,
          child: _ReloadLine(
            reload.stateOf(tab),
            tab.page?.browser?.loadProgress,
            key: ValueKey(tab.id),
          ),
        ),
      ],
    );
  }

  /// The shown tab, with a VPN tag while it goes through the VPN. A tap
  /// opens the search with its address selected, so typing replaces it; a
  /// hold reloads it ([PhoneReload]). Another tab's pill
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
          onReload: tab?.canReload == true ? reload.reload : null,
          reload: tab == null ? ReloadState.none : reload.stateOf(tab),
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

  /// The Tools sheet: the workspace menu and the shown tab's own actions.
  Future<void> _tools(BuildContext context) async {
    menu.opened();
    await _sheet(context, (_) => ToolsSheet(w, actions, menu, reload));
    menu.closed();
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

// An app tab's reload, which reports no progress.
final _noProgress = ValueNotifier<double?>(null);

/// The line along the bar's top edge while the shown tab reloads: moving, or
/// filling with a Browser page's [progress] once the page reports it. A
/// reload that ends runs it to the end and fades it; one that fails takes it
/// away. Keyed by tab, so showing another tab never plays the ending.
class _ReloadLine extends StatefulWidget {
  const _ReloadLine(this.state, this.progress, {super.key});
  final ReloadState state;
  final ValueListenable<double?>? progress;

  @override
  State<_ReloadLine> createState() => _ReloadLineState();
}

class _ReloadLineState extends State<_ReloadLine>
    with SingleTickerProviderStateMixin {
  late final _ending = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 450),
  );

  @override
  void didUpdateWidget(_ReloadLine old) {
    super.didUpdateWidget(old);
    if (widget.state == ReloadState.reloading) {
      _ending.reset();
    } else if (old.state == ReloadState.reloading &&
        widget.state == ReloadState.none) {
      _ending.forward(from: 0);
    }
  }

  @override
  void dispose() {
    _ending.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final still = MediaQuery.disableAnimationsOf(context);
    Widget line(double? value) => LinearProgressIndicator(
      value: value,
      minHeight: 3,
      backgroundColor: Colors.transparent,
    );
    if (widget.state == ReloadState.reloading) {
      return ValueListenableBuilder(
        valueListenable: widget.progress ?? _noProgress,
        // With reduced motion the line holds still.
        builder: (context, progress, _) =>
            line(progress ?? (still ? .3 : null)),
      );
    }
    return AnimatedBuilder(
      animation: _ending,
      builder: (context, _) => _ending.isAnimating
          ? Opacity(opacity: 1 - _ending.value, child: line(1))
          : const SizedBox.shrink(),
    );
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
