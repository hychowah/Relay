// The toolbar search's list, below its field.
import 'package:material_ui/material_ui.dart';

import 'browser_route.dart';
import 'split_layout.dart';
import 'tab_icon.dart';
import 'workspace_style.dart';
import 'tab_search_box.dart';
import 'toolbar_search.dart';

/// The toolbar search's list, a view of [ToolbarSearch]: what Enter does
/// across the top, then the open tabs that match what was typed and the
/// visited pages, side by side when the list is at least [sideBySide] wide
/// and tabs above pages otherwise, then why only words match the tabs, if
/// they do. A column with no rows is left out. While Alt (Option on the Mac)
/// is held, each row shows the key that opens it. A click with Ctrl (Cmd on
/// the Mac) held opens the typed text, a page or a Browser tab's page in a
/// new tab.
class ToolbarSearchList extends StatelessWidget {
  const ToolbarSearchList(this.search, {super.key});
  final ToolbarSearch search;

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
          onTap: () => search.openTab(tab, newTab: newTabHeld()),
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
              : key('${row + 1}'),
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
          onTap: () => search.openPage(page, newTab: newTabHeld()),
        ),
    ];
    final columns = [
      if (tabs.isNotEmpty)
        _column(search.addressMode ? 'Open pages' : 'Tabs', tabs, small),
      if (pages.isNotEmpty) _column('History', pages, small),
    ];
    return LayoutBuilder(
      builder: (context, size) => SingleChildScrollView(
        padding: const EdgeInsets.all(6),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (!search.showingOpenPages) ...[
              _top(selected: at == null),
              if (columns.isNotEmpty) const Divider(height: 9),
            ],
            if (columns.length == 2 && size.maxWidth >= sideBySide)
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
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
          ],
        ),
      ),
    );
  }

  /// What Enter does while no row is highlighted: switch to the open tab it
  /// names, or else open the field's text, an address or a search.
  Widget _top({required bool selected}) {
    final tab = search.enterTab, text = search.controller.text;
    return ListTile(
      dense: true,
      selected: selected,
      shape: _rowShape,
      leading: tab != null
          ? TabIcon(tab, size: 16)
          : Icon(
              namedAddress(text) == null ? Icons.search : Icons.public,
              size: 16,
            ),
      minLeadingWidth: 16,
      title: Text(
        tab?.title ?? text,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
      ),
      trailing: tab == null ? null : const Text('Switch to tab'),
      onTap: () => search.openTop(newTab: newTabHeld()),
    );
  }

  Widget _column(String title, List<Widget> rows, TextStyle style) => Column(
    mainAxisSize: MainAxisSize.min,
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(12, 4, 12, 2),
        child: Text(title, style: style),
      ),
      ...rows,
    ],
  );
}

final _rowShape = RoundedRectangleBorder(
  borderRadius: BorderRadius.circular(7),
);
