import 'dart:math' as math;
import 'dart:ui' show lerpDouble;

import 'package:material_ui/material_ui.dart';

import 'split_layout.dart';
import 'tab_icon.dart';
import 'workspace.dart';

/// Which tabs a strip shows once they do not all fit at the narrowest: a run
/// of whole tabs between two counters, moved to bring the selected tab into
/// view, or by the wheel or a swipe one tab at a time.
class TabOverflow {
  TabOverflow(TickerProvider vsync)
    : motion = AnimationController(vsync: vsync, value: 1);
  static const widest = 196.0, narrowest = 100.0;

  /// Runs while the shown tabs move.
  final AnimationController motion;

  /// The first tab shown, by index.
  int first = 0;
  // The strip's width at the last layout, where the shown tabs move from,
  // and wheel or swipe travel not yet turned into a step.
  double? _room;
  double _from = 0, _travel = 0;

  /// The first tab shown at this point of the motion, in tab indexes.
  double get shownFirst =>
      lerpDouble(_from, first, Curves.easeOutCubic.transform(motion.value))!;

  /// Each tab's width, how many show in [room] and how many counters stand
  /// for the others: one at each end once they do not all fit at the
  /// narrowest. Where not even one tab fits between two, the selected tab
  /// shows with one counter for all the others.
  static ({double width, int shown, int counters}) fit(double room, int count) {
    if (count == 0) return (width: widest, shown: 0, counters: 0);
    if (room / count >= narrowest) {
      return (width: math.min(room / count, widest), shown: count, counters: 0);
    }
    final inner = room - 2 * TabOverflowButton.width;
    if (inner < narrowest) {
      return (width: room - TabOverflowButton.width, shown: 1, counters: 1);
    }
    final shown = inner ~/ narrowest;
    return (width: inner / shown, shown: shown, counters: 2);
  }

  /// Fits [count] tabs in [room]. A new width brings the tab at [selected]
  /// into view at once; otherwise the shown tabs only keep the right end
  /// filled.
  ({double width, int shown, int counters}) layout(
    double room,
    int count,
    int selected,
  ) {
    final fit = TabOverflow.fit(room, count);
    if (_room == room) {
      first = first.clamp(0, math.max(0, count - fit.shown));
    } else {
      first = _firstFor(fit.shown, count, selected);
      _from = first.toDouble();
      _room = room;
    }
    return fit;
  }

  int _firstFor(int shown, int count, int selected) {
    var to = first;
    if (selected >= 0 && selected < to) to = selected;
    if (selected >= to + shown) to = selected - shown + 1;
    return to.clamp(0, math.max(0, count - shown));
  }

  /// Moves the shown tabs over [duration] so that the tab at [selected] is
  /// among them and the right end stays filled.
  void reveal(int count, int selected, Duration duration) {
    final room = _room;
    if (room == null) return;
    _moveTo(_firstFor(fit(room, count).shown, count, selected), duration);
  }

  /// Turns wheel or swipe [travel], positive towards the right end, into
  /// steps of one tab; says whether the shown tabs moved.
  bool nudge(double travel, int count, Duration duration) {
    final room = _room;
    if (room == null) return false;
    final shown = fit(room, count).shown;
    _travel = travel.sign == _travel.sign ? _travel + travel : travel;
    if (_travel.abs() < 20) return false;
    final int to = (first + _travel.sign.toInt()).clamp(
      0,
      math.max(0, count - shown),
    );
    _travel = 0;
    return _moveTo(to, duration);
  }

  bool _moveTo(int to, Duration duration) {
    if (to == first) return false;
    _from = shownFirst;
    first = to;
    if (duration == Duration.zero) {
      motion.value = 1;
    } else {
      motion.duration = duration;
      motion.forward(from: 0);
    }
    return true;
  }

  void dispose() => motion.dispose();
}

/// The counter at one end of a tab strip too full to show every tab: how many
/// tabs are hidden past that end, and on a click their list, in strip order,
/// to pick or close one. With none hidden on its side it shows only a dimmed
/// arrow, so the strip keeps its layout.
class TabOverflowButton extends StatelessWidget {
  const TabOverflowButton({
    super.key,
    required this.hidden,
    required this.left,
    required this.selected,
    required this.onSelect,
    required this.onClose,
  });
  final List<WorkspaceTab> hidden;

  /// Whether it is the counter at the left end; null for the one counter of
  /// a strip that has room for no more.
  final bool? left;
  final WorkspaceTab? selected;
  final ValueChanged<WorkspaceTab> onSelect, onClose;

  static const width = 44.0;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final arrow = Icon(
      switch (left) {
        true => Icons.chevron_left,
        false => Icons.chevron_right,
        null => Icons.expand_more,
      },
      size: 16,
      color: hidden.isEmpty
          ? colors.onSurfaceVariant.withValues(alpha: .35)
          : colors.onSurfaceVariant,
    );
    if (hidden.isEmpty) {
      return SizedBox(
        width: width,
        child: Center(child: arrow),
      );
    }
    final count = Text(
      '${hidden.length}',
      style: TextStyle(
        fontSize: 12,
        fontWeight: FontWeight.w600,
        fontFeatures: const [FontFeature.tabularFigures()],
        color: colors.onSurfaceVariant,
      ),
    );
    return TabListMenu(
      tabs: hidden,
      selected: selected,
      onSelect: onSelect,
      onClose: onClose,
      face: (toggle) => SizedBox(
        width: width,
        child: Center(
          child: Tooltip(
            message:
                '${hidden.length} more ${hidden.length == 1 ? 'tab' : 'tabs'}'
                '${switch (left) {
                  true => ' to the left',
                  false => ' to the right',
                  null => '',
                }}',
            child: InkWell(
              borderRadius: BorderRadius.circular(8),
              onTap: toggle,
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 8),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: left == true ? [arrow, count] : [count, arrow],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// [tabs] in a menu below [face], each to pick ([onSelect]) or close
/// ([onClose]), [selected] marked; [face] opens and closes it, and
/// [onOpenChanged] hears it open and close.
class TabListMenu extends StatefulWidget {
  const TabListMenu({
    super.key,
    required this.tabs,
    required this.selected,
    required this.onSelect,
    required this.onClose,
    required this.face,
    this.onOpenChanged,
  });
  final List<WorkspaceTab> tabs;
  final WorkspaceTab? selected;
  final ValueChanged<WorkspaceTab> onSelect, onClose;
  final ValueChanged<bool>? onOpenChanged;

  /// The menu's button, given what opens the menu, or closes it while open.
  final Widget Function(VoidCallback toggle) face;

  @override
  State<TabListMenu> createState() => _TabListMenuState();
}

class _TabListMenuState extends State<TabListMenu> {
  bool _open = false;

  void _opened(bool open) {
    _open = open;
    widget.onOpenChanged?.call(open);
  }

  @override
  void dispose() {
    // Taken away while open, as when the window widens past it, the menu
    // calls no onClose; it is told once the frame ends, as a listener may
    // not redraw while the tree is being taken down.
    if (widget.onOpenChanged case final changed? when _open) {
      WidgetsBinding.instance.addPostFrameCallback((_) => changed(false));
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final TabListMenu(:tabs, :selected, :onSelect, :onClose, :face) = widget;
    return MenuAnchor(
      animated: !MediaQuery.disableAnimationsOf(context),
      alignmentOffset: const Offset(0, 4),
      onOpen: () => _opened(true),
      onClose: () => _opened(false),
      builder: (context, controller, _) => face(
        () => controller.isOpen ? controller.close() : controller.open(),
      ),
      menuChildren: [
        for (final tab in tabs)
          MenuItemButton(
            leadingIcon: tab is SplitTab
                ? SplitMap(tab, color: colors.primary)
                : TabIcon(tab, size: 15, selected: tab == selected),
            trailingIcon: IconButton(
              tooltip: 'Close ${tab.title}',
              visualDensity: VisualDensity.compact,
              iconSize: 14,
              onPressed: () => onClose(tab),
              icon: const Icon(Icons.close),
            ),
            onPressed: () => onSelect(tab),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 260),
              child: Text(tab.title, overflow: TextOverflow.ellipsis),
            ),
          ),
      ],
    );
  }
}

/// The number of open tabs in a rounded square, as a Tabs button shows it.
class TabCount extends StatelessWidget {
  const TabCount(this.count, {super.key});
  final int count;

  @override
  Widget build(BuildContext context) => Container(
    width: 22,
    height: 22,
    alignment: Alignment.center,
    decoration: BoxDecoration(
      border: Border.all(
        color: Theme.of(context).colorScheme.onSurfaceVariant,
        width: 2,
      ),
      borderRadius: BorderRadius.circular(6),
    ),
    child: Text(
      '$count',
      style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w700),
    ),
  );
}
