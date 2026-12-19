// The toolbar search's list, hung from its field.
import 'package:material_ui/material_ui.dart';

import 'browser_route.dart';
import 'split_layout.dart';
import 'tab_icon.dart';
import 'workspace.dart';
import 'workspace_style.dart';
import 'tab_search_box.dart';
import 'toolbar_search.dart';

/// The toolbar search's list, a view of [ToolbarSearch]: what Enter does
/// across the top, then the open tabs that match what was typed, with the
/// matching apps that are not open below them, and the visited pages, side
/// by side when the list is at least [sideBySide] wide and tabs above pages
/// otherwise, then why only words match the tabs, if they do. [upward], for a list above its field, turns that order over so
/// it reads outward from the field, best nearest. A column with no rows is
/// left out. Rows that do something other than visit a page say what at
/// their end, so the typed address, an open tab and a visited page tell
/// apart at a glance; while Alt (Option on the Mac) is held, each row below
/// the top one shows the key that opens it instead. A pick opens in a new tab while
/// [ToolbarSearch.newTab].
class ToolbarSearchList extends StatelessWidget {
  const ToolbarSearchList(this.search, {super.key, this.upward = false});
  final ToolbarSearch search;
  final bool upward;

  /// The narrowest list whose columns stand side by side.
  static const sideBySide = 600.0;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final at = search.highlighted, numbered = search.numbered;
    final small = TextStyle(fontSize: 12, color: colors.onSurfaceVariant);
    Widget? key(String label) => numbered ? Text(label, style: small) : null;
    final tabs = [
      for (final (row, tab) in search.tabRows.indexed)
        TabResultTile(
          tab,
          selected: at == (pages: false, row: row),
          onTap: () => search.openTab(tab),
          trailing: search.showingOpenPages
              ? Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    if (MediaQuery.sizeOf(context).width >= wideWorkspace &&
                        tab is! SplitTab &&
                        tab != search.w.active &&
                        search.w.active != null)
                      IconButton(
                        tooltip: 'Open beside current page',
                        icon: const Icon(Icons.vertical_split, size: 17),
                        onPressed: () => search.openBeside(tab),
                      ),
                    IconButton(
                      tooltip: 'Close ${tab.title}',
                      icon: const Icon(Icons.close, size: 17),
                      onPressed: () => search.w.closeTab(tab),
                    ),
                  ],
                )
              : key('${row + 1}') ?? _switchLabel(tab, small),
        ),
      for (final (row, app) in search.appRows.indexed)
        ListTile(
          dense: true,
          selected: at == (pages: false, row: search.tabRows.length + row),
          shape: _rowShape,
          leading: const Icon(Icons.grid_view_rounded, size: 16),
          minLeadingWidth: 16,
          title: Text(app.name, maxLines: 1, overflow: TextOverflow.ellipsis),
          trailing:
              key('${search.tabRows.length + row + 1}') ??
              Text('Open app', style: small),
          onTap: () => search.openApp(app),
        ),
    ];
    final pages = [
      for (final (row, page) in search.pageRows.indexed)
        ListTile(
          dense: true,
          selected: at == (pages: true, row: row),
          shape: _rowShape,
          leading: const Icon(Icons.history, size: 16),
          minLeadingWidth: 16,
          title: Text(
            page.title.isEmpty ? page.url : page.title,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
          subtitle: page.title.isEmpty
              ? null
              : Text(page.url, maxLines: 1, overflow: TextOverflow.ellipsis),
          trailing: key('⇧${row + 1}'),
          onTap: () => search.openPage(page),
        ),
    ];
    final columns = [
      if (tabs.isNotEmpty)
        _column(search.addressMode ? 'Open pages' : 'Tabs', tabs, small),
      if (pages.isNotEmpty) _column('History', pages, small),
    ];
    return LayoutBuilder(
      builder: (context, size) {
        final parts = [
          if (!search.showingOpenPages) ...[
            _top(selected: at == null, small: small),
            if (columns.isNotEmpty) const Divider(height: 9),
          ],
          if (columns.length == 2 && size.maxWidth >= sideBySide)
            Row(
              crossAxisAlignment: upward
                  ? CrossAxisAlignment.end
                  : CrossAxisAlignment.start,
              children: [
                Expanded(child: columns.first),
                const SizedBox(width: 6),
                Expanded(child: columns.last),
              ],
            )
          else
            ...columns,
          if (search.note case final note?)
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 6, 12, 6),
              child: Text(note, style: small),
            ),
        ];
        // Reversed, an overflowing list opens on its best rows.
        return SingleChildScrollView(
          reverse: upward,
          padding: const EdgeInsets.all(6),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: upward ? parts.reversed.toList() : parts,
          ),
        );
      },
    );
  }

  /// What Enter does while no row is highlighted: switch to the open tab it
  /// names, or else open the field's text, an address or a search.
  Widget _top({required bool selected, required TextStyle small}) {
    final tab = search.enterTab, text = search.controller.text;
    final address = namedAddress(text) != null;
    return ListTile(
      dense: true,
      selected: selected,
      shape: _rowShape,
      leading: tab != null
          ? TabIcon(tab, size: 16)
          : Icon(address ? Icons.public : Icons.search, size: 16),
      minLeadingWidth: 16,
      title: Text(
        tab?.title ?? text,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
      ),
      trailing: tab != null
          ? _switchLabel(tab, small)
          : Text(address ? 'Go to address' : 'Search', style: small),
      onTap: search.openTop,
    );
  }

  /// Says a pick switches to [tab], unless it opens the tab's page anew.
  Widget? _switchLabel(WorkspaceTab tab, TextStyle style) =>
      search.switches(tab) ? Text('Switch to tab', style: style) : null;

  /// A column's [title] above its rows, best first, or best last when
  /// [upward].
  Widget _column(String title, List<Widget> rows, TextStyle style) => Column(
    mainAxisSize: MainAxisSize.min,
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(12, 4, 12, 2),
        child: Text(title, style: style),
      ),
      ...upward ? rows.reversed : rows,
    ],
  );
}

final _rowShape = RoundedRectangleBorder(
  borderRadius: BorderRadius.circular(7),
);
