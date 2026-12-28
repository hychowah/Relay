// Android only. The phone's Tools sheet, every pick in the right thumb's
// reach.
import 'dart:math';

import 'package:material_ui/material_ui.dart';

import 'phone_reload.dart';
import 'tab_pill.dart';
import 'workspace.dart';
import 'workspace_menu.dart';

/// The Tools sheet as the workspace and the recording stand now. The
/// workspace menu shows as tiles four to a row, filled from the bottom row
/// up, so the likeliest pick sits nearest the thumb and the whole menu stays
/// in the lower half of the screen. A submenu, such as Appearance, opens its
/// settings in the tiles' place. At the foot are the shown tab's own actions
/// as large buttons: Record, Back, Forward, VPN and Reload, those that do
/// not apply to the tab turned off. A pick closes the sheet and hands back
/// its work.
class ToolsSheet extends StatefulWidget {
  const ToolsSheet(
    this.workspace,
    this.actions,
    this.menu,
    this.reload, {
    super.key,
  });
  final Workspace workspace;
  final ShellActions actions;
  final WorkspaceMenuItems menu;
  final PhoneReload reload;

  @override
  State<ToolsSheet> createState() => _ToolsSheetState();
}

class _ToolsSheetState extends State<ToolsSheet> {
  static const _across = 4;

  /// The submenu whose settings show in place of the tiles.
  MenuSubmenu? _open;

  Workspace get w => widget.workspace;

  void _choose(VoidCallback work) => Navigator.pop(context, work);

  // The foot follows the tab and the recording while the sheet is open, as
  // a page that finishes loading can go back.
  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: Listenable.merge([w, w.recorder]),
    builder: (context, _) => Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Flexible(
          child: SingleChildScrollView(
            reverse: true,
            padding: const EdgeInsets.symmetric(horizontal: 8),
            child: AnimatedSize(
              duration: MediaQuery.disableAnimationsOf(context)
                  ? Duration.zero
                  : const Duration(milliseconds: 180),
              alignment: Alignment.bottomCenter,
              child: switch (_open) {
                final submenu? => _settings(submenu),
                null => _tiles([
                  for (final group in widget.menu.groups()) ...group.items,
                ]),
              },
            ),
          ),
        ),
        const Divider(height: 9),
        _foot(),
      ],
    ),
  );

  /// [entries] in rows of tiles, the first row at the bottom; a short top
  /// row keeps to the right, where the thumb reaches higher.
  Widget _tiles(List<MenuEntry> entries) {
    final rows = [
      for (var i = 0; i < entries.length; i += _across)
        entries.sublist(i, min(i + _across, entries.length)),
    ];
    return Column(
      children: [
        for (final row in rows.reversed)
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              for (var i = row.length; i < _across; i++) const Spacer(),
              for (final entry in row) Expanded(child: _tile(entry)),
            ],
          ),
      ],
    );
  }

  Widget _tile(MenuEntry entry) => switch (entry) {
    MenuAction(:final label, :final icon, :final run, :final badge) => _Tile(
      label,
      Badge(isLabelVisible: badge, child: Icon(icon)),
      onTap: () => _choose(run),
    ),
    MenuChoice(:final label, :final selected, :final run) => _Tile(
      label,
      Icon(selected ? Icons.radio_button_checked : Icons.radio_button_off),
      onTap: () => _choose(run),
    ),
    MenuToggle() => MenuToggleView(
      entry,
      (on, turn) => _Tile(
        entry.label,
        Icon(on ? Icons.check_box : Icons.check_box_outline_blank),
        onTap: () => _choose(() => turn(!on)),
      ),
    ),
    MenuSubmenu(:final label, :final icon) => _Tile(
      label,
      Icon(icon),
      opens: true,
      onTap: () => setState(() => _open = entry),
    ),
  };

  /// [submenu]'s settings as rows, under a row that goes back to the tiles.
  Widget _settings(MenuSubmenu submenu) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      ListTile(
        leading: const Icon(Icons.arrow_back),
        title: Text(
          submenu.label,
          style: const TextStyle(fontWeight: FontWeight.w600),
        ),
        onTap: () => setState(() => _open = null),
      ),
      for (final part in submenu.parts) ...[
        const Divider(height: 9),
        for (final entry in part) _row(entry),
      ],
    ],
  );

  Widget _row(MenuEntry entry) => switch (entry) {
    MenuAction(:final label, :final icon, :final run, :final badge) => ListTile(
      leading: Badge(isLabelVisible: badge, child: Icon(icon)),
      title: Text(label),
      onTap: () => _choose(run),
    ),
    MenuChoice(:final label, :final selected, :final run) => Semantics(
      checked: selected,
      inMutuallyExclusiveGroup: true,
      child: ListTile(
        leading: Icon(
          selected ? Icons.radio_button_checked : Icons.radio_button_off,
        ),
        title: Text(label),
        onTap: () => _choose(run),
      ),
    ),
    MenuToggle() => MenuToggleView(
      entry,
      (on, turn) => Semantics(
        checked: on,
        child: ListTile(
          leading: Icon(on ? Icons.check_box : Icons.check_box_outline_blank),
          title: Text(entry.label),
          onTap: () => _choose(() => turn(!on)),
        ),
      ),
    ),
    MenuSubmenu(:final label, :final icon) => ListTile(
      leading: Icon(icon),
      title: Text(label),
      trailing: const Icon(Icons.chevron_right),
      onTap: () => setState(() => _open = entry),
    ),
  };

  /// The shown tab's own actions.
  Widget _foot() {
    final tab = w.active;
    final browser = tab?.page?.browser;
    Widget button(
      String label,
      IconData icon,
      VoidCallback? work, {
      bool on = false,
    }) {
      final make = on ? FilledButton.new : FilledButton.tonal;
      return Expanded(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 3),
          child: make(
            onPressed: work == null ? null : () => _choose(work),
            style: FilledButton.styleFrom(
              minimumSize: const Size(0, 64),
              padding: EdgeInsets.zero,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(14),
              ),
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(icon, size: 20),
                const SizedBox(height: 4),
                Text(label, style: const TextStyle(fontSize: 11)),
              ],
            ),
          ),
        ),
      );
    }

    return Padding(
      padding: const EdgeInsets.fromLTRB(7, 4, 7, 10),
      child: Row(
        children: [
          button(
            w.recorder.recording ? 'Stop' : 'Record',
            Icons.fiber_manual_record_outlined,
            () => widget.actions.run(WorkspaceAction.record),
            on: w.recorder.recording,
          ),
          button(
            'Report',
            Icons.flag_outlined,
            () => widget.actions.run(WorkspaceAction.reportBug),
          ),
          button(
            'Back',
            Icons.arrow_back,
            browser != null && tab!.page!.canGoBack
                ? () => w.browserAction('back')
                : null,
          ),
          button(
            'Forward',
            Icons.arrow_forward,
            browser?.canGoForward == true
                ? () => w.browserAction('forward')
                : null,
          ),
          button(
            'VPN',
            Icons.vpn_lock_outlined,
            tab != null && vpnSwitchable(tab) ? w.toggleVpn : null,
            on: tab?.vpn == true,
          ),
          // As holding the pill does; a new tab has no page to reload.
          button(
            'Reload',
            Icons.refresh,
            tab?.canReload == true ? widget.reload.reload : null,
          ),
        ],
      ),
    );
  }
}

/// A workspace menu entry as a tile: its icon in a round well over its
/// label. Unlike the foot's filled page actions, a tile has no frame of its
/// own; one that [opens] settings has a chevron after its label.
class _Tile extends StatelessWidget {
  const _Tile(this.label, this.icon, {required this.onTap, this.opens = false});
  final String label;
  final Widget icon;
  final VoidCallback onTap;
  final bool opens;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(14),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(2, 8, 2, 6),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 46,
              height: 46,
              decoration: BoxDecoration(
                color: colors.surfaceContainerHighest,
                shape: BoxShape.circle,
              ),
              child: IconTheme.merge(
                data: IconThemeData(size: 22, color: colors.onSurface),
                child: Center(child: icon),
              ),
            ),
            const SizedBox(height: 6),
            Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Flexible(
                  child: Text(
                    label,
                    textAlign: TextAlign.center,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 12,
                      height: 1.2,
                      color: colors.onSurface,
                    ),
                  ),
                ),
                if (opens) const Icon(Icons.chevron_right, size: 14),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
