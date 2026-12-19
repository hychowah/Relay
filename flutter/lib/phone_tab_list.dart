// Android only. The phone's tab list sheet, which the phone bar's Tabs opens.
import 'package:material_ui/material_ui.dart';

import 'previous_tab.dart';
import 'tab_search_box.dart';
import 'toolbar_search.dart';
import 'workspace.dart';
import 'workspace_menu.dart';

/// The open tabs by last use, the shown one at the bottom and the one
/// before it just above, each with Close, the shown one too; at the foot,
/// the search and a new tab. A pick is the work the sheet hands back.
class TabListSheet extends StatelessWidget {
  const TabListSheet(
    this.workspace,
    this.actions,
    this.search,
    this.previous, {
    super.key,
  });

  final Workspace workspace;
  final ShellActions actions;
  final ToolbarSearch search;
  final PreviousTab previous;
  Workspace get w => workspace;

  @override
  Widget build(BuildContext context) {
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
}
