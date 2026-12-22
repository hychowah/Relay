// The toolbar search's list, hung from its field.
import 'package:material_ui/material_ui.dart';

import 'browser_route.dart';
import 'split_layout.dart';
import 'tab_icon.dart';
import 'workspace.dart';
import 'workspace_style.dart';
import 'tab_search_box.dart';
import 'toolbar_search.dart';

/// The toolbar search's list, a view of [ToolbarSearch]: what Enter does across
/// the top, then the open tabs that match what was typed, with the matching
/// apps that are not open below them, and the visited pages, side by side when
/// the list is at least [sideBySide] wide and tabs above pages otherwise, then
/// why only words match the tabs, if they do. [upward], for a list above its
/// field, turns that order over so it reads outward from the field, best
/// nearest. A column with no rows is left out. Each kind of row has its own
/// mark, so they tell apart at a glance, even without colour: the typed text's
/// are filled, an open tab's outlined, a visited page's bare. Rows that do
/// something other than visit a page also show a label with an icon, filled
/// or outlined to match; while Alt (Option on the Mac) is held, each row below
/// the top one shows the key that opens it instead. Each listed tab has a
/// close button. The mouse moves the same highlight as the keys. A pick opens
/// in a new tab while [ToolbarSearch.newTab].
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
          leading: _TabMark(tab),
          selected: at == (pages: false, row: row),
          onTap: () => search.openTab(tab),
          trailing: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (!search.showingOpenPages)
                ?(key('${row + 1}') ?? _switchLabel(tab))
              else if (MediaQuery.sizeOf(context).width >= wideWorkspace &&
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
          ),
        ),
      for (final (row, app) in search.appRows.indexed)
        ListTile(
          dense: true,
          selected: at == (pages: false, row: search.tabRows.length + row),
          shape: _rowShape,
          leading: SizedBox(
            width: _markSize,
            child: OwnIcon(
              search.w.appIcons.of(app.id),
              size: 16,
              color: Theme.of(context).colorScheme.onSurfaceVariant,
              fallback: Icons.grid_view_rounded,
            ),
          ),
          minLeadingWidth: 16,
          title: Text(app.name, maxLines: 1, overflow: TextOverflow.ellipsis),
          trailing:
              key('${search.tabRows.length + row + 1}') ??
              const _ActionLabel(Icons.add, 'Open app'),
          onTap: () => search.openApp(app),
        ),
    ];
    final pages = [
      for (final (row, page) in search.pageRows.indexed)
        ListTile(
          dense: true,
          selected: at == (pages: true, row: row),
          shape: _rowShape,
          leading: const _BareMark(Icons.history),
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
        _column(
          search.addressMode ? 'Open pages' : 'Tabs',
          _hoverable(tabs, pages: false),
          small,
        ),
      if (pages.isNotEmpty)
        _column('History', _hoverable(pages, pages: true), small),
    ];
    return LayoutBuilder(
      builder: (context, size) {
        final parts = [
          if (!search.showingOpenPages) ...[
            HighlightOnHover(
              onHover: () => search.highlight(null),
              child: _top(selected: at == null),
            ),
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
  Widget _top({required bool selected}) {
    final tab = search.enterTab, text = search.controller.text;
    final address = namedAddress(text) != null;
    return ListTile(
      dense: true,
      selected: selected,
      shape: _rowShape,
      leading: tab != null
          ? _TabMark(tab)
          : _TypedMark(address ? Icons.public : Icons.search),
      minLeadingWidth: 16,
      title: Text(
        tab?.title ?? text,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
      ),
      trailing: tab != null
          ? _switchLabel(tab)
          : address
          ? const _ActionLabel(
              Icons.arrow_forward,
              'Go to address',
              filled: true,
            )
          : const _ActionLabel(Icons.search, 'Search', filled: true),
      onTap: search.openTop,
    );
  }

  /// Says a pick switches to [tab], unless it opens the tab's page anew.
  Widget? _switchLabel(WorkspaceTab tab) => search.switches(tab)
      ? const _ActionLabel(Icons.tab, 'Switch to tab')
      : null;

  /// A column's [rows], each highlighted when the mouse moves over it.
  List<Widget> _hoverable(List<Widget> rows, {required bool pages}) => [
    for (final (row, tile) in rows.indexed)
      HighlightOnHover(
        onHover: () => search.highlight((pages: pages, row: row)),
        child: tile,
      ),
  ];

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

/// The width of every row's mark, so the titles line up.
const _markSize = 26.0;

/// The typed text's mark: its icon in a filled circle.
class _TypedMark extends StatelessWidget {
  const _TypedMark(this.icon);
  final IconData icon;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Container(
      width: _markSize,
      height: _markSize,
      decoration: BoxDecoration(color: colors.primary, shape: BoxShape.circle),
      child: Icon(icon, size: 15, color: colors.onPrimary),
    );
  }
}

/// An open tab's mark: its icon in a frame shaped like a tab.
class _TabMark extends StatelessWidget {
  const _TabMark(this.tab);
  final WorkspaceTab tab;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Container(
      width: _markSize,
      height: _markSize,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        border: Border.all(color: colors.outline),
        borderRadius: const BorderRadius.vertical(
          top: Radius.circular(7),
          bottom: Radius.circular(3),
        ),
      ),
      child: TabIcon(tab, size: 15),
    );
  }
}

/// A plain row's mark: its icon, bare.
class _BareMark extends StatelessWidget {
  const _BareMark(this.icon);
  final IconData icon;

  @override
  Widget build(BuildContext context) => SizedBox(
    width: _markSize,
    child: Icon(
      icon,
      size: 16,
      color: Theme.of(context).colorScheme.onSurfaceVariant,
    ),
  );
}

/// What a pick does, as a label with an icon: [filled] for the typed text,
/// outlined otherwise.
class _ActionLabel extends StatelessWidget {
  const _ActionLabel(this.icon, this.label, {this.filled = false});
  final IconData icon;
  final String label;
  final bool filled;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final ink = filled ? colors.onPrimary : colors.onSurface;
    return DecoratedBox(
      decoration: BoxDecoration(
        color: filled ? colors.primary : null,
        border: filled ? null : Border.all(color: colors.outline),
        borderRadius: BorderRadius.circular(99),
      ),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(7, 3, 9, 3),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 13, color: ink),
            const SizedBox(width: 4),
            Text(
              label,
              style: TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w500,
                color: ink,
              ),
            ),
          ],
        ),
      ),
    );
  }
}
