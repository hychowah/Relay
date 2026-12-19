// Android only. The phone's one bar below the page, in the right thumb's
// reach, with the tab list and Tools sheets it opens.
import 'package:flutter/foundation.dart';
import 'package:material_ui/material_ui.dart';

import 'chat_dock.dart';
import 'page_surface.dart';
import 'phone_reload.dart';
import 'previous_tab.dart';
import 'tab_overflow.dart';
import 'tab_pill.dart';
import 'tab_search_box.dart';
import 'toolbar_search.dart';
import 'toolbar_search_input.dart';
import 'workspace.dart';
import 'workspace_menu.dart';
import 'workspace_style.dart';

/// The phone's one bar below the page, in place of the desktop's top bar:
/// the shown tab as a pill that opens [search] with its address, then Tabs
/// (the tab list), Chat and Tools (the page's own actions and the workspace
/// menu). While the search is open the bar is its
/// field, with a New tab toggle in place of Ctrl. Every list it opens reads
/// from the bottom up, so the likeliest pick sits nearest the thumb.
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

  /// The order tabs were shown in, which the tab list follows.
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
                  Expanded(child: ToolbarSearchInput(search)),
                  const SizedBox(width: 6),
                  _newTabToggle(),
                ]
              : [
                  Expanded(child: _pill()),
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
  /// opens the search with its address selected, so typing replaces it.
  Widget _pill() {
    final tab = w.active;
    return SizedBox(
      height: 46,
      child: TabPill(
        tab,
        onTap: search.editAddress,
        onReload: reload.canReload(tab) ? reload.reload : null,
        reload: tab == null ? ReloadState.none : reload.stateOf(tab),
        tooltip: toolbarSearchHint,
        badge: tab != null && tab.vpn && vpnTabsOpen ? const VpnTag() : null,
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
                reload.canReload(tab) ? reload.reload : null,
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
