// The address bar's list, below the selected Browser tab's address field.
import 'package:material_ui/material_ui.dart';

import 'address_bar.dart';
import 'browser_route.dart';
import 'tab_icon.dart';
import 'tab_search_box.dart';

/// The address bar's list, a view of [AddressInput]: what Enter does across
/// the top, then the open tabs that match what was typed and the visited
/// pages, side by side when the list is at least [sideBySide] wide and tabs
/// above pages otherwise. A column with no rows is left out. While Alt
/// (Option on the Mac) is held, each row shows the key that opens it.
class AddressList extends StatelessWidget {
  const AddressList(this.input, {super.key});
  final AddressInput input;

  /// The narrowest list whose columns stand side by side.
  static const sideBySide = 600.0;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final at = input.highlighted, numbered = input.numbered;
    Widget? key(String label) => numbered
        ? Text(
            label,
            style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant),
          )
        : null;
    final tabs = [
      for (final (row, tab) in input.tabRows.indexed)
        TabResultTile(
          tab,
          selected: at == (pages: false, row: row),
          onTap: () => input.switchTo(tab),
          trailing: key('${row + 1}'),
        ),
    ];
    final pages = [
      for (final (row, page) in input.pageRows.indexed)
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
          onTap: () => input.openPage(page),
        ),
    ];
    final columns = [
      if (tabs.isNotEmpty) _column('Tabs', tabs, colors),
      if (pages.isNotEmpty) _column('History', pages, colors),
    ];
    return Material(
      color: colors.surface,
      elevation: 8,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: BorderSide(color: colors.outline),
      ),
      clipBehavior: Clip.antiAlias,
      child: LayoutBuilder(
        builder: (context, size) => SingleChildScrollView(
          padding: const EdgeInsets.all(6),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              _top(selected: at == null),
              const Divider(height: 9),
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
            ],
          ),
        ),
      ),
    );
  }

  /// What Enter does while no row is highlighted: switch to the open tab it
  /// names, or else open the field's text, an address or a search.
  Widget _top({required bool selected}) {
    final tab = input.enterTab, text = input.controller.text;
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
      onTap: input.openTop,
    );
  }

  Widget _column(String title, List<Widget> rows, ColorScheme colors) => Column(
    mainAxisSize: MainAxisSize.min,
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(12, 4, 12, 2),
        child: Text(
          title,
          style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant),
        ),
      ),
      ...rows,
    ],
  );
}

final _rowShape = RoundedRectangleBorder(
  borderRadius: BorderRadius.circular(7),
);
