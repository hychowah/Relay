import 'package:flutter/foundation.dart';
import 'package:material_ui/material_ui.dart';

import 'area_capture.dart';
import 'chat_dock.dart';
import 'conversation_view.dart';
import 'new_tab_page.dart';
import 'page_switch.dart';
import 'phone_reload.dart';
import 'region_capture.dart';
import 'relay_records.dart';
import 'split_layout.dart';
import 'tab_icon.dart';
import 'tab_pictures.dart';
import 'tab_search.dart';
import 'tab_search_box.dart';
import 'window_capture.dart';
import 'workspace.dart';

/// Every tab's page in one keyed slot of one stack, so showing it alone, in a
/// split pane or hidden only moves it and never recreates its native view.
/// [onResized] runs on each step of a divider drag so the tab strip's map
/// follows; the workspace hears only the drag's end.
class PageStack extends StatefulWidget {
  const PageStack(
    this.workspace,
    this.desktop,
    this.capture,
    this.layout,
    this.onChoose,
    this.onServers,
    this.onResized, {
    super.key,
    this.search,
    this.pictures,
    this.reload,
    this.slideOnSwitch = false,
  });
  final Workspace workspace;

  /// Split panes and drop zones show only in a wide workspace.
  final bool desktop;

  final AreaCapture capture;

  /// A tab dropped on a pane shows the page again, ending chat only.
  final ChatLayout layout;

  /// Opens the app chosen on a new tab page.
  final Future<void> Function(WorkspaceApp) onChoose;

  /// Opens the App servers screen for an app tab that could not load.
  final VoidCallback onServers;
  final VoidCallback onResized;

  /// Finds the tab a split pane shows next; without it a pane offers none.
  final TabSearch? search;

  /// Desktop only. Pictures of tabs for a pane's search. While one shows
  /// anywhere, in a search or a tab's hover card, the shown pages dim.
  final TabPictures? pictures;

  /// Android only. The phone's reload: a reloading app tab shows its old
  /// page's picture, faded under a spinner, in its place; a page that failed
  /// to load offers Try again.
  final PhoneReload? reload;

  /// Android only. Pages slide across when another tab shows ([PageSwitch]).
  final bool slideOnSwitch;
  @override
  State<PageStack> createState() => _PageStackState();
}

class _PageStackState extends State<PageStack>
    with SingleTickerProviderStateMixin {
  ColorScheme get colors => Theme.of(context).colorScheme;
  Workspace get w => widget.workspace;
  // Made at once, so it follows the shown tab before any page exists.
  late final PageSwitch? switching;

  @override
  void initState() {
    super.initState();
    switching = widget.slideOnSwitch ? PageSwitch(w, this) : null;
  }

  @override
  void dispose() {
    switching?.dispose();
    super.dispose();
  }

  /// The pane a tab is being dragged over and the side it would take; no
  /// side when it would take the pane itself.
  (WorkspaceTab, SplitSide?)? dropping;

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, area) => _pages(area.biggest, widget.desktop),
  );

  Widget _pages(Size size, bool desktop) {
    final split = desktop ? w.shownSplit?.layout : null;
    final area = Offset.zero & size;
    final rects = <WorkspaceTab, Rect>{};
    final dividers = <(SplitBranch, Rect, Rect)>[];
    if (split != null) {
      split.layOut(
        area,
        pane: (tab, rect) => rects[tab] = rect,
        divider: (branch, area, line) => dividers.add((branch, area, line)),
      );
    } else if (w.active case final tab?) {
      rects[tab] = area;
    }
    final shown = rects.keys.toList();
    Widget pane(WorkspaceTab tab, Widget child, {Key? key}) =>
        Positioned.fromRect(key: key, rect: rects[tab] ?? area, child: child);

    final frame = split == null ? 0.0 : 2.0;
    // In a split, each pane's title row, with the pane's buttons, sits at
    // the top. A page in fullscreen fills its pane.
    bool full(WorkspaceTab tab) => tab.page?.browser?.fullScreen == true;
    double title(WorkspaceTab tab) =>
        split == null || full(tab) ? 0 : _PaneTitle.height;
    // A row of the pane, [top] pixels inside its frame.
    Rect row(WorkspaceTab tab, double top, double height) {
      final rect = rects[tab]!;
      return Rect.fromLTWH(
        rect.left + frame,
        rect.top + frame + top,
        rect.width - 2 * frame,
        height,
      );
    }

    // What shows in place of the page, such as its error, starts below it.
    Widget below(WorkspaceTab tab, Widget child, {Key? key}) {
      final rect = rects[tab] ?? area;
      final top = title(tab) == 0 ? 0.0 : frame + title(tab);
      return Positioned.fromRect(
        key: key,
        rect: Rect.fromLTRB(rect.left, rect.top + top, rect.right, rect.bottom),
        child: child,
      );
    }

    // A tab dropped on a pane takes the side whose edge is nearest.
    Widget dropZone(WorkspaceTab target) => pane(
      target,
      Builder(
        builder: (zone) {
          SplitSide? side(Offset global) {
            final box = zone.findRenderObject()! as RenderBox;
            return SplitSide.nearest(box.globalToLocal(global), box.size);
          }

          return DragTarget<WorkspaceTab>(
            onWillAcceptWithDetails: (details) =>
                details.data != target && details.data is! SplitTab,
            onMove: (details) {
              final next = (target, side(details.offset));
              if (dropping != next) setState(() => dropping = next);
            },
            onLeave: (_) {
              if (dropping?.$1 == target) setState(() => dropping = null);
            },
            onAcceptWithDetails: (details) {
              setState(() {
                dropping = null;
                widget.layout.showPage();
              });
              w.dropInSplit(details.data, target, side(details.offset));
            },
            builder: (context, candidates, _) {
              final hover = dropping;
              if (candidates.isEmpty || hover == null || hover.$1 != target) {
                return const SizedBox.expand();
              }
              final at = hover.$2;
              final highlight = BoxDecoration(
                color: colors.primary.withValues(alpha: .12),
                border: Border.all(color: colors.primary, width: 2),
              );
              if (at == null) {
                // A tab that has a pane already trades places with this one.
                final swap = w.shownSplit?.layout.contains(candidates.first);
                return DecoratedBox(
                  key: const ValueKey('drop-centre'),
                  decoration: highlight,
                  child: Center(
                    child: Chip(
                      avatar: const Icon(Icons.swap_horiz, size: 16),
                      label: Text(swap == true ? 'Swap panes' : 'Show here'),
                    ),
                  ),
                );
              }
              return Align(
                alignment: switch (at) {
                  SplitSide.left => Alignment.centerLeft,
                  SplitSide.right => Alignment.centerRight,
                  SplitSide.top => Alignment.topCenter,
                  SplitSide.bottom => Alignment.bottomCenter,
                },
                child: FractionallySizedBox(
                  widthFactor: at.axis == Axis.horizontal ? .5 : 1,
                  heightFactor: at.axis == Axis.vertical ? .5 : 1,
                  child: DecoratedBox(
                    key: ValueKey('drop-${at.name}'),
                    decoration: highlight,
                  ),
                ),
              );
            },
          );
        },
      ),
    );

    // A failed load is retried with Try again on the phone, and by showing
    // the tab again or Reload on the desktop. An app page that did not get
    // ready in time has not failed yet, but offers Try again too.
    final reload = widget.reload;
    String failure(WorkspaceTab tab) => tab.reloadFailed && reload == null
        ? '${tab.error}\n$reloadRetryHint'
        : tab.error!;
    VoidCallback? retry(WorkspaceTab tab) =>
        tab.reloadFailed || !tab.isBrowser ? reload?.reload : null;
    Widget failureActions(WorkspaceTab tab) => Wrap(
      spacing: 16,
      runSpacing: 16,
      children: [
        if (retry(tab) case final retry?)
          FilledButton.icon(
            onPressed: retry,
            icon: const Icon(Icons.refresh),
            label: const Text('Try again'),
          ),
        // The app's server may be stopped.
        if (!tab.isBrowser)
          OutlinedButton.icon(
            onPressed: widget.onServers,
            icon: const Icon(Icons.dns_outlined),
            label: const Text('App servers'),
          ),
      ],
    );

    return Stack(
      children: [
        for (final tab in w.tabs)
          if (tab.page != null)
            pane(
              tab,
              key: ValueKey(tab.id),
              // The selected pane's outline is a frame around its page,
              // never a drawing over the page: anything painted over a
              // native page takes its mouse on macOS. Both panes keep the
              // frame, so selecting only changes a colour and never resizes
              // a page.
              Builder(
                builder: (context) {
                  final edge = ColoredBox(
                    color: split != null && w.active == tab
                        ? colors.primary.withValues(alpha: .45)
                        : Colors.transparent,
                  );
                  return Stack(
                    children: [
                      Positioned(
                        left: 0,
                        right: 0,
                        top: 0,
                        height: frame,
                        child: edge,
                      ),
                      Positioned(
                        left: 0,
                        right: 0,
                        bottom: 0,
                        height: frame,
                        child: edge,
                      ),
                      Positioned(
                        left: 0,
                        top: frame,
                        bottom: frame,
                        width: frame,
                        child: edge,
                      ),
                      Positioned(
                        right: 0,
                        top: frame,
                        bottom: frame,
                        width: frame,
                        child: edge,
                      ),
                      Positioned.fill(
                        left: frame,
                        top: frame + title(tab),
                        right: frame,
                        bottom: frame,
                        child: switch (switching) {
                          final switching? => switching.place(
                            context,
                            tab,
                            PageSlot(page: tab.page!),
                            shown: rects.containsKey(tab),
                            split: split != null,
                          ),
                          null => Offstage(
                            offstage: !rects.containsKey(tab),
                            child: PageSlot(page: tab.page!),
                          ),
                        },
                      ),
                    ],
                  );
                },
              ),
            ),
        if (w.active == null)
          Positioned.fill(
            child: NewTabPage(
              apps: w.allowedApps,
              appIcon: w.appIcons.of,
              onChoose: widget.onChoose,
              onShow: w.refreshApps,
              devices: w.otherDevices,
              onOpenDevice: w.openDeviceTabs,
            ),
          ),
        for (final tab in shown) ...[
          if (widget.capture.pickingOn(tab) case final image?)
            below(
              tab,
              RegionCapture(
                key: ValueKey(image),
                image: image,
                onDone: widget.capture.finish,
              ),
            ),
          if (tab.appId == null)
            below(
              tab,
              key: ValueKey('new-${tab.id}'),
              NewTabPage(
                apps: w.allowedApps,
                appIcon: w.appIcons.of,
                onChoose: widget.onChoose,
                onShow: w.refreshApps,
                devices: w.otherDevices,
                onOpenDevice: w.openDeviceTabs,
              ),
            ),
          if (tab.report != null && (tab.page == null || tab.error != null))
            below(
              tab,
              key: ValueKey('report-${tab.id}'),
              SavedReport(
                report: tab.report!,
                error: tab.error == null ? null : failure(tab),
                actions: failureActions(tab),
              ),
            ),
          if (tab.error != null && tab.report == null)
            below(
              tab,
              key: ValueKey('error-${tab.id}'),
              Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  spacing: 16,
                  children: [Text(failure(tab)), failureActions(tab)],
                ),
              ),
            ),
          if (tab.appId != null &&
              tab.page == null &&
              tab.report == null &&
              tab.error == null &&
              reload?.pictureOf(tab) == null)
            below(
              tab,
              key: ValueKey('loading-${tab.id}'),
              const Center(child: CircularProgressIndicator()),
            ),
          if (reload?.pictureOf(tab) case final picture?)
            below(
              tab,
              key: ValueKey('reload-${tab.id}'),
              _ReloadCover(picture),
            ),
          if (widget.pictures case final pictures?)
            below(tab, key: ValueKey('dim-${tab.id}'), _Dim(pictures.showing)),
          if (title(tab) > 0)
            Positioned.fromRect(
              key: ValueKey('title-${tab.id}'),
              rect: row(tab, 0, title(tab)),
              child: _PaneTitle(tab, selected: w.active == tab),
            ),
          // The other pane's tint is painted over its page on purpose: on
          // macOS a native page loses the mouse wherever Flutter paints over
          // it, so one click there selects the pane.
          if (split != null && w.active != tab)
            pane(
              tab,
              key: ValueKey('pane-${tab.id}'),
              GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTapDown: (_) {
                  w.recorder.action('select tab', {'tab': tab.title});
                  w.select(tab);
                },
                child: ColoredBox(
                  color: colors.onSurface.withValues(alpha: .04),
                ),
              ),
            ),
          // Above the tint, so they act on their own pane in one click.
          if (title(tab) > 0) ...[
            if (widget.search case final search?)
              Positioned(
                key: ValueKey('pane-search-${tab.id}'),
                left: row(tab, 0, 0).left,
                top: row(tab, 0, 0).top,
                right: area.right - row(tab, 0, 0).right + _PaneButtons.width,
                height: title(tab),
                child: _PaneSearch(w, search, tab, widget.pictures),
              ),
            Positioned(
              key: ValueKey('pane-buttons-${tab.id}'),
              top: row(tab, 0, 0).top,
              right: area.right - row(tab, 0, 0).right,
              width: _PaneButtons.width,
              height: title(tab),
              child: _PaneButtons(w, widget.search, tab),
            ),
          ],
        ],
        for (final (index, (branch, area, line)) in dividers.indexed)
          Positioned.fromRect(
            key: ValueKey('split-divider-$index'),
            rect: line,
            child: _divider(branch, area),
          ),
        if (desktop) ...[for (final tab in shown) dropZone(tab)],
      ],
    );
  }

  Widget _divider(SplitBranch branch, Rect area) {
    final horizontal = branch.axis == Axis.horizontal;
    void drag(DragUpdateDetails details) {
      if (horizontal) {
        branch.resize(details.delta.dx, area.width);
      } else {
        branch.resize(details.delta.dy, area.height);
      }
      widget.onResized();
    }

    return MouseRegion(
      cursor: horizontal
          ? SystemMouseCursors.resizeColumn
          : SystemMouseCursors.resizeRow,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onHorizontalDragUpdate: horizontal ? drag : null,
        onHorizontalDragEnd: horizontal ? (_) => w.changed() : null,
        onVerticalDragUpdate: horizontal ? null : drag,
        onVerticalDragEnd: horizontal ? null : (_) => w.changed(),
        onDoubleTap: () {
          branch.fraction = .5;
          w.changed();
        },
        child: ColoredBox(color: colors.outline),
      ),
    );
  }
}

/// A split pane's title row, above its page: what the
/// pane shows, with room at its end for the pane's buttons.
class _PaneTitle extends StatelessWidget {
  const _PaneTitle(this.tab, {required this.selected});
  static const height = 32.0;
  final WorkspaceTab tab;
  final bool selected;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.only(left: 12, right: _PaneButtons.width),
      child: Row(
        children: [
          TabIcon(tab, size: 15, selected: selected),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              tab.title,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: 12,
                color: selected ? colors.onSurface : colors.onSurfaceVariant,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// A split pane's own buttons, at the end of its title row: search for
/// another tab to show in the pane, or take the pane out of the split. Each
/// acts on its own pane, selected or not.
class _PaneButtons extends StatelessWidget {
  const _PaneButtons(this.w, this.search, this.tab);
  static const width = 66.0;
  final Workspace w;
  final TabSearch? search;
  final WorkspaceTab tab;

  // Split view is desktop only, so the buttons keep a desktop size whatever
  // platform pads tap targets.
  static final _style = IconButton.styleFrom(
    minimumSize: const Size(28, 28),
    padding: const EdgeInsets.all(5),
    iconSize: 16,
    tapTargetSize: MaterialTapTargetSize.shrinkWrap,
  );

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisAlignment: MainAxisAlignment.end,
      children: [
        if (search case final search?)
          // Inside the field's tap region, so a second press closes the
          // search rather than closing and opening it again.
          TextFieldTapRegion(
            child: IconButton(
              style: _style,
              tooltip: 'Show another tab here',
              onPressed: () => search.open && search.pane == tab
                  ? search.hide()
                  : search.show(
                      InPane(tab, w.shownSplit?.layout.tabs ?? const []),
                    ),
              icon: const Icon(Icons.swap_horiz),
            ),
          ),
        const SizedBox(width: 2),
        IconButton(
          style: _style,
          tooltip: 'Remove from split view',
          onPressed: () => w.leaveSplit(tab),
          icon: const Icon(Icons.close),
        ),
        const SizedBox(width: 4),
      ],
    );
  }
}

/// A dark veil over a page while [on], so a preview picture over the page
/// stands out even in the page's own colours. Nothing is painted otherwise,
/// since anything painted over a native page takes its mouse on macOS.
class _Dim extends StatelessWidget {
  const _Dim(this.on);
  final ValueListenable<bool> on;

  @override
  Widget build(BuildContext context) => ValueListenableBuilder(
    valueListenable: on,
    builder: (context, on, _) => !on
        ? const SizedBox.shrink()
        : IgnorePointer(
            child: TweenAnimationBuilder(
              tween: Tween(begin: 0.0, end: .4),
              duration: MediaQuery.disableAnimationsOf(context)
                  ? Duration.zero
                  : const Duration(milliseconds: 120),
              builder: (context, alpha, _) => ColoredBox(
                color: Theme.of(context).colorScheme.scrim
                    .withValues(alpha: alpha),
              ),
            ),
          ),
  );
}

/// The tab search of a split pane, over its title row while open: before
/// anything is typed it lists every tab the pane can show, and the picked
/// tab takes the pane.
class _PaneSearch extends StatelessWidget {
  const _PaneSearch(this.w, this.search, this.tab, this.pictures);
  final Workspace w;
  final TabSearch search;
  final WorkspaceTab tab;
  final TabPictures? pictures;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: search,
    builder: (context, _) => search.open && search.pane == tab
        ? ColoredBox(
            // The title row stays under the field.
            color: Theme.of(context).colorScheme.surface,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 4),
              child: Align(
                alignment: Alignment.centerLeft,
                child: TabSearchBox(
                  search,
                  hint: 'Search tabs to show here',
                  pictures: pictures,
                  onPick: (other) => w.showInPane(tab, other),
                  footer: ListTile(
                    dense: true,
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(7),
                    ),
                    leading: const Icon(Icons.add, size: 16),
                    minLeadingWidth: 16,
                    title: const Text('Choose an app…'),
                    onTap: () {
                      search.hide();
                      w.showInPane(tab);
                    },
                  ),
                ),
              ),
            ),
          )
        : const SizedBox(),
  );
}

/// Android only. A reloading app tab's old page, faded under a spinner, in
/// the page's place until the tab is back on the screen it was on.
class _ReloadCover extends StatelessWidget {
  const _ReloadCover(this.picture);
  final Uint8List picture;

  @override
  Widget build(BuildContext context) => ColoredBox(
    color: Theme.of(context).colorScheme.surface,
    child: Stack(
      fit: StackFit.expand,
      children: [
        Opacity(
          opacity: .45,
          child: Image.memory(
            picture,
            fit: BoxFit.cover,
            alignment: Alignment.topCenter,
            gaplessPlayback: true,
          ),
        ),
        const Center(child: CircularProgressIndicator()),
      ],
    ),
  );
}
