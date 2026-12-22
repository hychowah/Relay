// A split pane's tab search, over the TabSearch model in tab_search.dart,
// and what the toolbar's one search box (toolbar_search.dart) shares with
// it: the tab row, the highlight under the mouse, the keyboard hand-over and
// the list's placement.
import 'dart:async';
import 'dart:math';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'tab_icon.dart';
import 'tab_pictures.dart';
import 'tab_search.dart';
import 'workspace.dart';

/// A split pane's open search, a field that fits the pane's title row, with
/// its tabs listed below it: before anything is typed every tab the pane can
/// show, then the matches; then [footer]. Arrow keys and the mouse move the
/// highlight through them, Enter or a click picks one for [onPick], and Esc or
/// a click elsewhere closes the search. It takes the keyboard when it opens,
/// even from a field that has it, such as the chat box.
class TabSearchBox extends StatefulWidget {
  const TabSearchBox(
    this.search, {
    super.key,
    required this.hint,
    required this.onPick,
    this.footer,
    this.pictures,
  });
  final TabSearch search;
  final String hint;
  final ValueChanged<WorkspaceTab> onPick;

  /// The list's last row, which closes the search itself when it acts.
  final Widget? footer;

  /// Desktop only. Shows the highlighted tab's picture beside the list, on
  /// the side of the window with more room, down to the window's foot.
  final TabPictures? pictures;
  @override
  State<TabSearchBox> createState() => _TabSearchBoxState();
}

class _TabSearchBoxState extends State<TabSearchBox> {
  TabSearch get search => widget.search;
  final _text = TextEditingController();
  final _focus = FocusNode();
  final _results = OverlayPortalController();
  final _highlightedTile = GlobalKey();
  // The search this box was opened for, so that it never closes the one
  // opened in its place, as the toolbar's does over a pane's search.
  late final _place = search.place;
  int _highlighted = 0;
  // The tab the user moved the highlight to, kept while the query stays.
  String? _chosen;
  bool _wasComposing = false;
  String _listed = '';

  bool get _composing => !_text.value.composing.isCollapsed;
  bool get _mine => search.open && search.place == _place;

  @override
  void initState() {
    super.initState();
    _update();
    search.addListener(_changed);
    // The controller, unlike onChanged, also reports an input method
    // committing text it composed without changing it.
    _text.addListener(() {
      if (_mine &&
          (_text.text != search.query || _composing != _wasComposing)) {
        _wasComposing = _composing;
        search.type(_text.text, composing: _composing);
      }
    });
    _focus.addListener(() {
      if (!_focus.hasFocus && _mine) search.hide();
    });
    // Autofocus does not take the keyboard from a field that has it, such as
    // the chat box, so the field asks for it once it is built.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && _mine) _focus.requestFocus();
    });
  }

  void _changed() => setState(_update);

  void _update() {
    if (!_mine) {
      _wasComposing = false;
      _text.clear();
    }
    if (_mine != _results.isShowing) {
      _mine ? _results.show() : _results.hide();
    }
    if (search.query != _listed) {
      _listed = search.query;
      _chosen = null;
    }
    // Otherwise the highlight stays on the top result, which Enter picks.
    final kept = search.results.indexWhere((tab) => tab.id == _chosen);
    if (kept < 0) _chosen = null;
    _highlighted = kept < 0 ? 0 : kept;
  }

  void _highlight(int index) {
    final id = search.results[index].id;
    if (index == _highlighted && id == _chosen) return;
    setState(() {
      _highlighted = index;
      _chosen = id;
    });
  }

  void _move(int by) {
    final count = search.results.length;
    _highlight((_highlighted + by + count) % count);
    // A pane's search can list more tabs than fit.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_highlightedTile.currentContext case final tile?) {
        unawaited(Scrollable.ensureVisible(tile));
      }
    });
  }

  @override
  void dispose() {
    search.removeListener(_changed);
    _text.dispose();
    _focus.dispose();
    super.dispose();
  }

  void _pick(WorkspaceTab tab) {
    search.pick(tab);
    widget.onPick(tab);
    giveKeyboardOnceShown(tab);
  }

  KeyEventResult _key(FocusNode _, KeyEvent event) {
    // While an input method composes, its keys pick and commit its text.
    if (event is KeyUpEvent || _composing) return KeyEventResult.ignored;
    final results = search.results;
    switch (event.logicalKey) {
      case LogicalKeyboardKey.arrowDown when results.isNotEmpty:
        _move(1);
      case LogicalKeyboardKey.arrowUp when results.isNotEmpty:
        _move(-1);
      case LogicalKeyboardKey.enter when results.isNotEmpty:
        _pick(results[_highlighted.clamp(0, results.length - 1)]);
      case LogicalKeyboardKey.escape:
        search.hide();
      default:
        return KeyEventResult.ignored;
    }
    return KeyEventResult.handled;
  }

  @override
  Widget build(BuildContext context) => OverlayPortal.overlayChildLayoutBuilder(
    controller: _results,
    overlayChildBuilder: _list,
    child: Focus(
      onKeyEvent: _key,
      child: TextField(
        controller: _text,
        focusNode: _focus,
        autofocus: true,
        onTapOutside: (_) {
          if (_mine) search.hide();
        },
        style: const TextStyle(fontSize: 13),
        decoration: InputDecoration(
          hintText: widget.hint,
          isDense: true,
          prefixIcon: const Icon(Icons.search, size: 16),
          prefixIconConstraints: const BoxConstraints(minWidth: 34),
          contentPadding: const EdgeInsets.symmetric(
            horizontal: 10,
            vertical: 5,
          ),
        ),
      ),
    ),
  );

  Widget _list(BuildContext context, OverlayChildLayoutInfo layout) {
    final colors = Theme.of(context).colorScheme;
    final results = search.results;
    return hangFromField(
      context,
      layout,
      width: 380,
      picture: switch ((
        widget.pictures,
        results.elementAtOrNull(_highlighted),
      )) {
        (final pictures?, final tab?) => TabPicture(
          pictures,
          tab,
          key: ValueKey(tab.id),
        ),
        _ => null,
      },
      child: ListView(
        shrinkWrap: true,
        padding: const EdgeInsets.all(6),
        children: [
          for (final (index, tab) in results.indexed)
            HighlightOnHover(
              onHover: () => _highlight(index),
              child: TabResultTile(
                tab,
                key: index == _highlighted ? _highlightedTile : null,
                selected: index == _highlighted,
                onTap: () => _pick(tab),
              ),
            ),
          if (results.isEmpty && search.query.isNotEmpty)
            const ListTile(dense: true, title: Text('No tab matches')),
          if (search.note case final note?)
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 6, 12, 6),
              child: Text(
                note,
                style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant),
              ),
            ),
          if (widget.footer case final footer?) ...[
            if (results.isNotEmpty || search.query.isNotEmpty)
              const Divider(height: 9),
            footer,
          ],
        ],
      ),
    );
  }
}

/// Whether a list hung from the field that [layout] places goes above it:
/// when the room below is short and more is above, as for the phone's bar
/// at the foot of the window.
bool hangsAbove(BuildContext context, OverlayChildLayoutInfo layout) =>
    _room(context, layout).up;

({bool up, double above, double below}) _room(
  BuildContext context,
  OverlayChildLayoutInfo layout,
) {
  final field = MatrixUtils.transformRect(
    layout.childPaintTransform,
    Offset.zero & layout.childSize,
  );
  // A lower split pane's field still has room below. The on-screen keyboard
  // covers the window's foot, so it is no room; it is read from the view,
  // since the shell changes it for its body (Scaffold, KeyboardOverPage).
  final keyboard = MediaQueryData.fromView(View.of(context)).viewInsets.bottom;
  final below = layout.overlaySize.height - keyboard - field.bottom;
  final above = field.top;
  return (up: below < 240 && above > below, above: above, below: below);
}

/// A search's list, [width] wide or as wide as the window allows, in its
/// card, hung from its field, which [layout] places, for a pane's search and
/// the toolbar's: below the field from its left edge, or above it when
/// [hangsAbove]; moved left only as far as it must be to stay inside the
/// window; no taller than the room. Desktop only: [picture] stands beside
/// the list, in its own card, on the side of the window with more room.
Widget hangFromField(
  BuildContext context,
  OverlayChildLayoutInfo layout, {
  required double width,
  required Widget child,
  Widget? picture,
}) {
  final colors = Theme.of(context).colorScheme;
  final window = layout.overlaySize;
  final field = MatrixUtils.transformRect(
    layout.childPaintTransform,
    Offset.zero & layout.childSize,
  );
  final wide = min(window.width - 16, width);
  final (:up, :above, :below) = _room(context, layout);
  final left = min(field.left, window.width - 8 - wide);
  final shape = RoundedRectangleBorder(
    borderRadius: BorderRadius.circular(12),
    side: BorderSide(color: colors.outline),
  );
  final room = (right: window.width - left - wide - 16, left: left - 16);
  final onRight = room.right >= room.left;
  return Stack(
    children: [
      Positioned(
        left: left,
        top: up ? null : field.bottom + 4,
        bottom: up ? window.height - field.top + 4 : null,
        width: wide,
        child: TextFieldTapRegion(
          child: ConstrainedBox(
            constraints: BoxConstraints(
              maxHeight: max(160.0, (up ? above : below) - 16),
            ),
            child: Material(
              color: colors.surface,
              elevation: 8,
              shape: shape,
              clipBehavior: Clip.antiAlias,
              child: child,
            ),
          ),
        ),
      ),
      if (picture != null && max(room.right, room.left) > 0)
        Positioned(
          left: onRight ? left + wide + 8 : 8,
          width: max(room.right, room.left),
          top: up ? 8 : field.bottom + 4,
          bottom: up ? window.height - field.top + 4 : 8,
          child: Align(
            alignment: onRight ? Alignment.topLeft : Alignment.topRight,
            child: Material(
              color: colors.surface,
              elevation: 8,
              shape: shape,
              clipBehavior: Clip.antiAlias,
              child: Padding(padding: const EdgeInsets.all(8), child: picture),
            ),
          ),
        ),
    ],
  );
}

/// A search list's row, [child], which the moving mouse highlights through
/// [onHover] in place of a hover colour of its own, so the list never marks
/// two rows. A row that comes under a still mouse, as the list opens or
/// scrolls, is not highlighted: Enter keeps what the keys chose.
class HighlightOnHover extends StatelessWidget {
  const HighlightOnHover({
    super.key,
    required this.onHover,
    required this.child,
  });
  final VoidCallback onHover;
  final Widget child;

  @override
  Widget build(BuildContext context) => MouseRegion(
    onHover: (_) => onHover(),
    child: Theme(
      data: Theme.of(context).copyWith(hoverColor: Colors.transparent),
      child: child,
    ),
  );
}

/// An open tab listed as a search result: its icon, its title and, for a
/// Browser tab, its site, then [trailing].
class TabResultTile extends StatelessWidget {
  const TabResultTile(
    this.tab, {
    super.key,
    required this.selected,
    required this.onTap,
    this.trailing,
    this.leading,
  });
  final WorkspaceTab tab;
  final bool selected;
  final VoidCallback onTap;
  final Widget? trailing;

  /// In place of the tab's icon.
  final Widget? leading;

  @override
  Widget build(BuildContext context) => ListTile(
    dense: true,
    selected: selected,
    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(7)),
    leading: leading ?? TabIcon(tab, size: 16),
    minLeadingWidth: 16,
    title: Text(tab.title, maxLines: 1, overflow: TextOverflow.ellipsis),
    subtitle: tab.isBrowser && tab.address != null
        ? Text(
            Uri.tryParse(tab.address!)?.host ?? tab.address!,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          )
        : null,
    trailing: trailing,
    onTap: onTap,
  );
}

/// Gives the page of [tab], just picked, the keyboard, as a browser's page
/// does when it switches tabs, so a key such as Space reaches the page rather
/// than Relay. An unloaded tab's page is waited for, and the page must be on
/// screen.
void giveKeyboardOnceShown(WorkspaceTab tab) => unawaited(
  (tab.reloading ?? Future<void>.value())
      .catchError((_) {})
      .then((_) => WidgetsBinding.instance.endOfFrame)
      .then((_) => tab.loadedPage?.takeKeyboard()),
);
