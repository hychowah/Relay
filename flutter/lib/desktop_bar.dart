// Desktop only. The one bar above the page on the Mac and Windows, and the
// toolbar search's place in it.
import 'dart:io' show Platform;

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'chat_dock.dart';
import 'pages/pages.dart';
import 'relay_keys.dart';
import 'tab_overflow.dart';
import 'tab_pictures.dart';
import 'tab_pill.dart';
import 'toolbar_search.dart';
import 'toolbar_search_input.dart';
import 'workspace.dart';
import 'workspace_menu.dart';

/// The one bar above the page on the Mac and Windows: Back, Forward and
/// Reload; the shown tab's pill ([ToolbarSearchField]) with the page's own
/// actions in its end; [tabs], or below 820 px the tab count and its list;
/// New tab, Record, Chat and [menu]. Everything acts on the selected tab, the
/// selected pane in a split. What does not apply is greyed (Back, Forward,
/// Reload) or absent inside the pill, so nothing outside the pill moves as
/// tabs change.
class DesktopBar extends StatelessWidget {
  const DesktopBar(
    this.workspace,
    this.layout,
    this.search,
    this.actions, {
    super.key,
    required this.menu,
    required this.tabs,
    this.pictures,
  });

  static const height = 52.0;

  /// The narrowest window that has room for the tab strip, and for a PDF's
  /// zoom in the pill.
  static const _chipsFrom = 820.0;

  final Workspace workspace;
  final ChatLayout layout;
  final ToolbarSearch search;
  final ShellActions actions;
  final WorkspaceMenuItems menu;

  /// The tab strip.
  final Widget tabs;

  /// Pictures of tabs beside the open search's list.
  final TabPictures? pictures;
  Workspace get w => workspace;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final width = MediaQuery.sizeOf(context).width;
    final wide = width >= _chipsFrom;
    final tab = w.active;
    final browser = tab?.page?.browser;
    // Keyed by its search, so a window resized across 820 px moves the open
    // field, with the keyboard, its text and its list, into its new place.
    final field = ToolbarSearchField(
      search,
      key: GlobalObjectKey(search),
      pictures: pictures,
      actions: tab == null ? null : _pageActions(tab, wide: wide),
    );
    return Container(
      height: height,
      padding: const EdgeInsets.only(left: 6, right: 10),
      decoration: BoxDecoration(
        color: colors.surfaceContainerHighest,
        border: Border(bottom: BorderSide(color: colors.outline)),
      ),
      child: Row(
        children: [
          IconButton(
            tooltip: 'Back',
            onPressed: tab?.page?.canGoBack == true ? w.goBack : null,
            icon: const Icon(Icons.arrow_back),
          ),
          IconButton(
            tooltip: 'Forward',
            onPressed: browser?.canGoForward == true
                ? () => w.browserAction('forward')
                : null,
            icon: const Icon(Icons.arrow_forward),
          ),
          IconButton(
            tooltip: 'Reload',
            onPressed: tab?.canReload == true ? w.reload : null,
            icon: const Icon(Icons.refresh),
          ),
          const SizedBox(width: 6),
          if (wide) ...[
            SizedBox(width: (width * .26).clamp(280, 360), child: field),
            const SizedBox(width: 12),
            Expanded(child: tabs),
          ] else ...[
            Expanded(child: field),
            const SizedBox(width: 4),
            TabListMenu(
              tabs: List.of(w.tabs),
              selected: tab,
              onSelect: actions.showTab,
              onClose: w.closeTab,
              onOpenChanged: (open) =>
                  menu.owners.topBar?.hold(TabListMenu, open),
              face: (toggle) => IconButton(
                tooltip: 'Tabs',
                onPressed: toggle,
                icon: TabCount(w.tabs.length),
              ),
            ),
          ],
          IconButton(
            tooltip: 'New tab',
            onPressed: actions.newTab,
            icon: const Icon(Icons.add),
          ),
          // The bar's other buttons fill a window narrower than this.
          if (width >= 480)
            IconButton(
              tooltip: 'Report a bug you just saw',
              onPressed: () => actions.run(WorkspaceAction.reportBug),
              icon: Icon(Icons.flag_outlined, color: colors.onSurfaceVariant),
            ),
          IconButton(
            tooltip: w.recorder.recording
                ? 'Recording. Stop and save'
                : 'Record a bug or request',
            onPressed: () => actions.run(WorkspaceAction.record),
            icon: w.recorder.recording
                ? const Icon(Icons.fiber_manual_record, color: Colors.red)
                : Icon(
                    Icons.fiber_manual_record_outlined,
                    color: colors.onSurfaceVariant,
                  ),
          ),
          IconButton(
            tooltip: 'Toggle chat',
            onPressed: actions.toggleChat,
            icon: Icon(
              Icons.chat_bubble_outline_rounded,
              color: layout.open ? colors.primary : colors.onSurfaceVariant,
            ),
          ),
          WorkspaceMenu(menu),
        ],
      ),
    );
  }

  /// The page's actions in the pill: Download PDF, a PDF's zoom where the
  /// window is [wide] (a pinch zooms too), Highlight, ad blocking and the VPN
  /// switch, each only where it applies. Null when none does.
  Widget? _pageActions(WorkspaceTab tab, {required bool wide}) {
    final browser = tab.page?.browser;
    final selection = tab.page?.context?['selection'];
    final selected = selection is String && selection.isNotEmpty;
    final showZoom = wide && browser?.pdf == true;
    final buttons = [
      if (browser?.pdf == true)
        IconButton(
          tooltip: 'Download PDF',
          onPressed: () => w.browserAction('downloadPdf'),
          icon: const Icon(Icons.download_outlined),
        ),
      if (showZoom) ...[
        IconButton(
          tooltip: 'Zoom out',
          onPressed: () => w.browserAction('zoomOut'),
          icon: const Icon(Icons.zoom_out),
        ),
        IconButton(
          tooltip: 'Zoom in',
          onPressed: () => w.browserAction('zoomIn'),
          icon: const Icon(Icons.zoom_in),
        ),
        IconButton(
          tooltip: 'Fit to width',
          onPressed: () => w.browserAction('zoomFit'),
          icon: const Icon(Icons.fit_screen),
        ),
      ],
      if (browser?.canHighlight == true)
        IconButton(
          tooltip: selected
              ? 'Highlight the selected text'
              : 'Select text on the page to highlight it',
          onPressed: selected ? () => w.browserAction('highlight') : null,
          icon: const Icon(Icons.border_color),
        ),
      if (browser?.blocking case final blocking?) AdBlockShield(blocking),
      if (vpnSwitchable(tab)) _vpnSwitch(tab),
    ];
    if (buttons.isEmpty) return null;
    return IconButtonTheme(
      data: IconButtonThemeData(
        style: IconButton.styleFrom(
          // Leave the site visible beside all six buttons and the VPN badge.
          minimumSize: Size(showZoom ? 24 : 30, 30),
          padding: EdgeInsets.symmetric(
            horizontal: showZoom ? 4 : 6,
            vertical: 6,
          ),
          iconSize: 15,
          tapTargetSize: MaterialTapTargetSize.shrinkWrap,
        ),
      ),
      child: Row(mainAxisSize: MainAxisSize.min, children: buttons),
    );
  }

  /// The phone's "VPN" tag while [tab] goes through NordVPN in WSL, a quiet
  /// icon while it uses the device's own network; either turns it.
  Widget _vpnSwitch(WorkspaceTab tab) {
    if (!tab.vpn) {
      return IconButton(
        tooltip: Platform.isWindows
            ? "VPN off: Windows' own network. Press to turn on."
            : "VPN off: the Mac's own network. Press to turn on.",
        onPressed: w.toggleVpn,
        icon: const Icon(Icons.vpn_lock_outlined),
      );
    }
    return Tooltip(
      message: 'VPN on: through NordVPN in WSL. Press to turn off.',
      child: InkWell(
        onTap: w.toggleVpn,
        borderRadius: BorderRadius.circular(8),
        child: const Padding(
          padding: EdgeInsets.symmetric(horizontal: 4, vertical: 6),
          child: VpnTag(),
        ),
      ),
    );
  }
}

/// The toolbar search's place in the bar, as wide as the bar gives it: while
/// closed the shown tab's pill, which a click opens with the tab's address
/// selected ([ToolbarSearch.editAddress]), [actions] in its end; while open
/// the field, its list hung below. Ctrl+Shift+F (Cmd+Shift+F) opens it empty
/// from anywhere, Ctrl+L (Cmd+L) with the address, unless a dialog is over
/// the workspace.
class ToolbarSearchField extends StatefulWidget {
  const ToolbarSearchField(
    this.search, {
    super.key,
    this.actions,
    this.pictures,
  });
  final ToolbarSearch search;
  final Widget? actions;
  final TabPictures? pictures;

  @override
  State<ToolbarSearchField> createState() => _ToolbarSearchFieldState();
}

class _ToolbarSearchFieldState extends State<ToolbarSearchField> {
  ToolbarSearch get search => widget.search;
  bool _open = false;

  @override
  void initState() {
    super.initState();
    search.addListener(_changed);
    HardwareKeyboard.instance.addHandler(_shortcut);
  }

  void _changed() {
    if (search.isOpen != _open) setState(() => _open = search.isOpen);
  }

  // A keyboard handler, unlike a Shortcuts widget, works wherever Flutter's
  // focus is, or with none, as when a Browser page has the keyboard and
  // leaves the key unused.
  bool _shortcut(KeyEvent event) {
    final empty = RelayKey.search.accepts(event);
    if (!empty && !RelayKey.address.accepts(event)) return false;
    // A dialog over the workspace keeps the keyboard.
    if (ModalRoute.isCurrentOf(context) == false) return false;
    empty ? search.open() : search.editAddress();
    return true;
  }

  @override
  void dispose() {
    search.removeListener(_changed);
    HardwareKeyboard.instance.removeHandler(_shortcut);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (_open) {
      return ToolbarSearchInput(search, pictures: widget.pictures);
    }
    final tab = search.workspace.active;
    final address = tab != null && tab.isBrowser ? tab.address : null;
    return SizedBox(
      height: 40,
      child: TabPill(
        tab,
        onTap: search.editAddress,
        tooltip: address == null || address == 'about:blank'
            ? toolbarSearchHint
            : address,
        end: widget.actions,
      ),
    );
  }
}
