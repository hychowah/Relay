// The toolbar search's open field and its list, shared by the desktop bar
// (ToolbarSearchField) and the phone's bar (PhoneBar).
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
/// stands beside the list. With [copyButton], as on the phone, where copying
/// from a field takes a long press and handles, a button at the field's end
/// copies its text.
class ToolbarSearchInput extends StatefulWidget {
  const ToolbarSearchInput(
    this.search, {
    super.key,
    this.pictures,
    this.copyButton = false,
  });
  final ToolbarSearch search;
  final TabPictures? pictures;
  final bool copyButton;

  @override
  State<ToolbarSearchInput> createState() => _ToolbarSearchInputState();
}

class _ToolbarSearchInputState extends State<ToolbarSearchInput> {
  // The list's place in the window is always shown, empty while nothing is
  // listed, so a change during a build never has to show or hide it.
  final _list = OverlayPortalController();
  late final _changes = Listenable.merge([search, search.controller]);
  ToolbarSearch get search => widget.search;

  /// The text the copy button last copied; the button shows a tick while the
  /// field still holds it.
  String? _copied;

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
      // Only a field with the copy button rebuilds as its text changes.
      child: widget.copyButton
          ? ListenableBuilder(listenable: search.controller, builder: _field)
          : _field(context, null),
    ),
  );

  Widget _field(BuildContext context, Widget? _) => TextField(
    controller: search.controller,
    focusNode: search.focus,
    onTapOutside: (_) => search.focus.unfocus(),
    inputFormatters: [TextInputFormatter.withFunction(search.edited)],
    // Enter acts before the field would give up the keyboard, which
    // closes the box and forgets the text.
    onEditingComplete: search.submitted,
    decoration: InputDecoration(
      hintText: toolbarSearchHint,
      isDense: true,
      prefixIcon: const Icon(Icons.search, size: 18),
      prefixIconConstraints: const BoxConstraints(minWidth: 34),
      suffixIcon: _copyButton(),
      // The button fits the dense field, so the field keeps its height
      // whether the button shows or not.
      suffixIconConstraints: const BoxConstraints.tightFor(
        width: 40,
        height: 40,
      ),
      contentPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 9),
    ),
  );

  /// Copies the field's text, all of it whatever is selected, and keeps the
  /// keyboard in the field; none while the field is empty.
  Widget? _copyButton() {
    final text = search.controller.text;
    if (!widget.copyButton || text.isEmpty) return null;
    final copied = text == _copied;
    return ExcludeFocus(
      child: IconButton(
        tooltip: copied ? 'Copied' : 'Copy',
        padding: EdgeInsets.zero,
        constraints: const BoxConstraints.tightFor(width: 40, height: 40),
        style: IconButton.styleFrom(
          tapTargetSize: MaterialTapTargetSize.shrinkWrap,
        ),
        icon: Icon(copied ? Icons.check : Icons.copy, size: 18),
        onPressed: () async {
          await Clipboard.setData(ClipboardData(text: text));
          if (mounted) setState(() => _copied = text);
        },
      ),
    );
  }

  /// The list, 640 wide so its columns stand side by side, and beside it the
  /// picture of the tab Enter would show: the highlighted open tab's, or,
  /// with no row highlighted, the one the top row switches to.
  Widget _hung(BuildContext context, OverlayChildLayoutInfo layout) {
    final tab = search.pictured;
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
