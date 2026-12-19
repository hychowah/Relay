// Android only. The phone's tab list sheet, which the phone bar's Tabs opens.
import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'previous_tab.dart';
import 'tab_search_box.dart';
import 'toolbar_search.dart';
import 'workspace.dart';
import 'workspace_menu.dart';

/// The open tabs by last use, the shown one at the bottom and the one
/// before it just above, each with Close, the shown one too; at the foot,
/// the search and a new tab. A pick is the work the sheet hands back.
///
/// Close closes the tab at once, but its row stays a moment to show it went:
/// it slides away toward Close and fades, then folds shut, so the rows above
/// glide down into its place.
class TabListSheet extends StatefulWidget {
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

  @override
  State<TabListSheet> createState() => _TabListSheetState();
}

class _TabListSheetState extends State<TabListSheet> {
  /// Tabs closed here whose rows are still leaving, each with whether it
  /// was the shown one, so its row leaves as it looked.
  final _leaving = <WorkspaceTab, bool>{};

  /// The rows as last drawn, top to bottom, so a leaving row keeps its place.
  var _rows = <WorkspaceTab>[];

  Workspace get w => widget.workspace;

  List<WorkspaceTab> _rowsNow() {
    final rows = widget.previous.byLastUse.reversed.toList();
    for (final (i, tab) in _rows.indexed) {
      if (_leaving.containsKey(tab) && !rows.contains(tab)) {
        rows.insert(math.min(i, rows.length), tab);
      }
    }
    return _rows = rows;
  }

  void _close(WorkspaceTab tab) {
    HapticFeedback.lightImpact();
    _leaving[tab] = tab == w.active;
    w.closeTab(tab);
  }

  @override
  Widget build(BuildContext context) {
    final actions = widget.actions;
    final search = widget.search;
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
                    for (final tab in _rowsNow())
                      _LeavingRow(
                        key: ObjectKey(tab),
                        leaving: _leaving.containsKey(tab),
                        onGone: () => setState(() => _leaving.remove(tab)),
                        child: TabResultTile(
                          tab,
                          selected: _leaving[tab] ?? tab == shown,
                          onTap: () => choose(() => actions.showTab(tab)),
                          trailing: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              if (_leaving[tab] ?? tab == shown)
                                const Text('Shown'),
                              IconButton(
                                tooltip: 'Close ${tab.title}',
                                icon: const Icon(Icons.close, size: 18),
                                onPressed: () => _close(tab),
                              ),
                            ],
                          ),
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

/// A row that, once [leaving], slides right and fades, then folds its height
/// away and calls [onGone]; at once where the phone asks for less motion.
/// A leaving row takes no taps.
class _LeavingRow extends StatefulWidget {
  const _LeavingRow({
    super.key,
    required this.leaving,
    required this.onGone,
    required this.child,
  });

  final bool leaving;
  final VoidCallback onGone;
  final Widget child;

  @override
  State<_LeavingRow> createState() => _LeavingRowState();
}

class _LeavingRowState extends State<_LeavingRow>
    with SingleTickerProviderStateMixin {
  late final _exit = AnimationController(vsync: this);

  late final _slide = Tween(begin: Offset.zero, end: const Offset(.3, 0))
      .animate(
        CurvedAnimation(
          parent: _exit,
          curve: const Interval(0, .55, curve: Curves.easeInCubic),
        ),
      );
  late final _fade = Tween(
    begin: 1.0,
    end: 0.0,
  ).animate(CurvedAnimation(parent: _exit, curve: const Interval(0, .5)));
  late final _fold = Tween(begin: 1.0, end: 0.0).animate(
    CurvedAnimation(
      parent: _exit,
      curve: const Interval(.45, 1, curve: Curves.easeInOutCubic),
    ),
  );

  @override
  void didUpdateWidget(_LeavingRow old) {
    super.didUpdateWidget(old);
    if (!widget.leaving || old.leaving) return;
    _exit.duration = MediaQuery.disableAnimationsOf(context)
        ? Duration.zero
        : const Duration(milliseconds: 380);
    _exit.forward().whenComplete(() {
      if (mounted) widget.onGone();
    });
  }

  @override
  void dispose() {
    _exit.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => IgnorePointer(
    ignoring: widget.leaving,
    child: ExcludeSemantics(
      excluding: widget.leaving,
      child: SizeTransition(
        sizeFactor: _fold,
        child: SlideTransition(
          position: _slide,
          child: FadeTransition(opacity: _fade, child: widget.child),
        ),
      ),
    ),
  );
}
