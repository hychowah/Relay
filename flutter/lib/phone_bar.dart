// Android only. The phone's one bar below the page, in the right thumb's
// reach, with the tab list and Tools sheets it opens.
import 'package:material_ui/material_ui.dart';

import 'chat_dock.dart';
import 'page_surface.dart';
import 'phone_tools_sheet.dart';
import 'previous_tab.dart';
import 'tab_overflow.dart';
import 'tab_pill.dart';
import 'tab_search_box.dart';
import 'toolbar_search.dart';
import 'toolbar_search_input.dart';
import 'workspace.dart';
import 'workspace_menu.dart';

/// The phone's one bar below the page, in place of the desktop's top bar:
/// the shown tab as a pill that opens [search] with its address, then Tabs
/// (the tab list), Chat and Tools (the page's own actions and the workspace
/// menu). While the search is open the bar is its
/// field, with a New tab toggle in place of Ctrl. Every sheet it opens puts
/// the likeliest pick at the bottom, nearest the thumb.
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

  /// The order tabs were shown in, which the tab list follows.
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
  }

  /// The shown tab, with a VPN tag while it goes through the VPN. A tap
  /// opens the search with its address selected, so typing replaces it; a
  /// long press reloads the page, an app tab's too.
  Widget _pill() {
    final tab = w.active;
    return SizedBox(
      height: 46,
      child: TabPill(
        tab,
        onTap: search.editAddress,
        onLongPress: w.reload,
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

  /// The Tools sheet: the workspace menu and the shown tab's own actions.
  Future<void> _tools(BuildContext context) async {
    menu.opened();
    await _sheet(context, (_) => ToolsSheet(w, actions, menu));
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
