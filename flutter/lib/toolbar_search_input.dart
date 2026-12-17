// The toolbar search's open field and its list, shared by the desktop
// toolbar (ToolbarSearchField) and the phone's bar (PhoneBar).
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'tab_pictures.dart';
import 'tab_search_box.dart';
import 'toolbar_search.dart';
import 'toolbar_search_list.dart';

/// The open [search]'s text field, which takes the keyboard once built,
/// and the list hung from it: below the field, or above a field low in the
/// window, where it reads upward so the likeliest pick sits next to the
/// field. On the desktop [pictures]' picture of the tab Enter would show
/// stands beside the list.
class ToolbarSearchInput extends StatefulWidget {
  const ToolbarSearchInput(this.search, {super.key, this.pictures});
  final ToolbarSearch search;
  final TabPictures? pictures;

  @override
  State<ToolbarSearchInput> createState() => _ToolbarSearchInputState();
}

class _ToolbarSearchInputState extends State<ToolbarSearchInput> {
  // The list's place in the window is always shown, empty while nothing is
  // listed, so a change during a build never has to show or hide it.
  final _list = OverlayPortalController();
  late final _changes = Listenable.merge([search, search.controller]);
  ToolbarSearch get search => widget.search;

  @override
  void initState() {
    super.initState();
    _list.show();
    // Autofocus does not take the keyboard from a field that has it, such as
    // the chat box, so the field asks for it once it is built.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && search.isOpen) search.focus.requestFocus();
    });
  }

  @override
  Widget build(BuildContext context) => OverlayPortal.overlayChildLayoutBuilder(
    controller: _list,
    overlayChildBuilder: (context, layout) => ListenableBuilder(
      listenable: _changes,
      builder: (context, _) =>
          search.listed ? _hung(context, layout) : const SizedBox.shrink(),
    ),
    child: Focus(
      canRequestFocus: false,
      onKeyEvent: (_, event) => search.key(event),
      child: TextField(
        controller: search.controller,
        focusNode: search.focus,
        onTapOutside: (_) => search.focus.unfocus(),
        inputFormatters: [TextInputFormatter.withFunction(search.edited)],
        // Enter acts before the field would give up the keyboard, which
        // closes the box and forgets the text.
        onEditingComplete: search.submitted,
        decoration: const InputDecoration(
          hintText: toolbarSearchHint,
          isDense: true,
          prefixIcon: Icon(Icons.search, size: 18),
          prefixIconConstraints: BoxConstraints(minWidth: 34),
          contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 9),
        ),
      ),
    ),
  );

  /// The list, 640 wide so its columns stand side by side, and beside it the
  /// picture of the tab Enter would show: the highlighted open tab's, or,
  /// with no row highlighted, the one the top row switches to.
  Widget _hung(BuildContext context, OverlayChildLayoutInfo layout) {
    final at = search.highlighted;
    final tab = at == null
        ? search.enterTab
        : at.pages
        ? null
        : search.tabRows[at.row];
    return hangFromField(
      context,
      layout,
      width: 640,
      picture: switch ((widget.pictures, tab)) {
        (final pictures?, final tab?) => TabPicture(
          pictures,
          tab,
          key: ValueKey(tab.id),
        ),
        _ => null,
      },
      child: ToolbarSearchList(search, upward: hangsAbove(context, layout)),
    );
  }
}

/// What the toolbar search's field shows while empty.
const toolbarSearchHint = 'Search tabs or type a web address';
