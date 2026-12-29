import 'dart:async';
import 'dart:io' show Platform;

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'android_frame_rate.dart';
import 'android_full_screen.dart';
import 'android_screen_notes.dart';
import 'app_library.dart';
import 'app_servers.dart';
import 'app_updates.dart';
import 'bug_reports.dart';
import 'chat_dock.dart';
import 'evaluation/test_cases.dart';
import 'projects.dart';
import 'provider_settings.dart';
import 'relay_keys.dart';
import 'shared_folders.dart';
import 'stored_data.dart';
import 'tab_memory.dart';
import 'tab_search.dart';
import 'address_switching.dart';
import 'tab_unloading.dart';
import 'top_bar_hiding.dart';
import 'vpn_sites_dialog.dart';
import 'window_capture.dart';
import 'workspace.dart';
import 'workspace_dialogs.dart';
import 'workspace_style.dart';

/// What the workspace menu and the shell's other controls run. Bug
/// reports name each use by [name] (except `record` and `reportBug`), so
/// names never change.
enum WorkspaceAction {
  record,
  reportBug,
  reports,
  servers,
  stored,
  folders,
  provider,
  bots,
  projects,
  memory,
  testCases,
  forward,
  library,
  updates,
  reconnect,
  chat,
  tabLimits,
  vpnSites,
}

/// Runs each [WorkspaceAction] for the workspace menu and the shell's other
/// controls: its dialog, recording and saving a bug report, installing an
/// update, reconnecting or showing chat only. It opens them through the
/// shell's context, so a step that would follow a closed shell is skipped.
class ShellActions {
  ShellActions(
    this._context,
    this.workspace,
    this._updates,
    this._layout,
    this._saveDraftNow,
    this._onConversationChosen, {
    this.tabUnloading,
  });
  final BuildContext _context;
  final Workspace workspace;

  /// What Tab limits sets; without it the menu has no Tab limits.
  final TabUnloading? tabUnloading;
  final AppUpdates? _updates;
  final ChatLayout _layout;
  // The shell's draft, saved at once before an update restarts the app.
  final Future<void> Function() _saveDraftNow;
  final VoidCallback _onConversationChosen;
  Workspace get w => workspace;
  bool _reportingBug = false;

  /// Opens a new tab and shows it; on a narrow window chat closes so the
  /// page shows.
  void newTab() {
    _layout.showPage();
    w.newTab();
    if (MediaQuery.sizeOf(_context).width < wideWorkspace) {
      _layout.closeChat();
    }
  }

  /// Shows [tab] alone, as a click on its chip or a tab search result does.
  void showTab(WorkspaceTab tab) {
    w.recorder.action('select tab', {'tab': tab.title});
    _layout.showPage();
    w.select(tab, alone: true, opened: true);
  }

  /// Opens chat, or closes it while open.
  void toggleChat() {
    w.recorder.action(_layout.open ? 'close chat' : 'open chat');
    if (!_layout.open) _newConversationIfIdle();
    _layout.toggle();
  }

  /// How long a conversation goes without a message, or the user choosing it,
  /// before opening chat starts a new one.
  static const idleConversation = Duration(hours: 1);

  // The conversation the user last chose on this device, and when.
  ({String? id, DateTime at})? _chosen;

  /// The user chose the shown conversation, from history or a dialog; it
  /// counts as active for [idleConversation].
  void conversationChosen() =>
      _chosen = (id: w.conversationId, at: DateTime.now());

  /// Chat opening on a conversation idle for [idleConversation], with no reply
  /// running, starts a new conversation with the same bot. The draft stays.
  /// Idle means no message, and not chosen on this device, in that time.
  void _newConversationIfIdle() {
    final last = DateTime.tryParse(w.messages.lastOrNull?.createdAt ?? '');
    if (last == null || w.running != null) return;
    final now = DateTime.now();
    if (now.difference(last) < idleConversation) return;
    final chosen = _chosen;
    if (chosen != null &&
        chosen.id == w.conversationId &&
        now.difference(chosen.at) < idleConversation) {
      return;
    }
    unawaited(
      w.newConversation().catchError((Object e) {
        w.error = e.toString();
        w.changed();
      }),
    );
  }

  // From empty, with the page shown now as the first note.
  void _startNoting(void Function() start) {
    start();
    w.recorder.focus(w.focusedPage?.appId, w.focusedPage?.id, phase: 'start');
  }

  Future<void> _recordBug() async {
    // While a report is captured or asked about, a start would clear what
    // that report is about to save.
    if (w.recorder.recording || _reportingBug) return _reportBug();
    _startNoting(w.recorder.start);
  }

  // Reports what the recorder holds: the user's recording, or else what the
  // background kept.
  Future<void> _reportBug() async {
    // Another click while a report is captured or asked about does nothing;
    // a second capture would clear the first one's page pictures.
    if (_reportingBug) return;
    _reportingBug = true;
    // Marks where the problem ended. Noting goes on during the capture, for
    // the pages' last notes, and a recording while the user describes the
    // bug.
    w.recorder.stopPressed(
      conversationId: w.conversationId,
      appId: w.focusedPage?.appId,
      tabId: w.focusedPage?.id,
    );
    try {
      // Capture before the dialog so the picture shows what the user saw.
      Uint8List? screenshot;
      try {
        screenshot = await captureWindow(_context);
      } catch (_) {
        /* The report is still useful without a picture. */
      }
      if (!w.recorder.recording) w.recorder.stop();
      if (!_context.mounted) return;
      final size = MediaQuery.sizeOf(_context);
      // Release builds strip Size.toString, so write the numbers out.
      final window = '${size.width.round()} × ${size.height.round()}';
      ({String id, String file})? saved;
      var category = 'bug';
      final discard = await showReportDialog(
        _context,
        (_) => ReportDialog(
          workspace: w,
          hasScreenshot: screenshot != null,
          save: (kind, description) async {
            category = kind;
            saved ??= await saveBugReport(
              w,
              description,
              category: kind,
              screenshot: screenshot,
              client: {
                'app': _updates?.installedLabel,
                if (Platform.isAndroid) 'android': await androidScreenState(),
                'window': window,
                'chatOpen': _layout.open,
                'chatOnly': _layout.only,
                'chatWidth': _layout.width,
              },
            );
            return saved!.id;
          },
        ),
      );
      if (saved case final result?) {
        _startNoting(w.recorder.keepRecent);
        if (_context.mounted) {
          final unstarted = discard == false && w.reportHandler != null;
          _showSavedReport(category, result.id, result.file, unstarted);
        }
      } else if (discard == true) {
        _startNoting(w.recorder.keepRecent);
      } else {
        w.recorder.resume();
      }
    } finally {
      _reportingBug = false;
    }
  }

  // A click on the notice copies the id in a form to paste into a request.
  // [unstarted]: Save only was chosen where a session could have been started.
  void _showSavedReport(
    String category,
    String id,
    String file,
    bool unstarted,
  ) {
    final messenger = ScaffoldMessenger.of(_context);
    final copy = '($category id: $id)';
    messenger.showSnackBar(
      SnackBar(
        content: MouseRegion(
          cursor: SystemMouseCursors.click,
          child: GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: () async {
              await Clipboard.setData(ClipboardData(text: copy));
              messenger
                ..hideCurrentSnackBar()
                ..showSnackBar(SnackBar(content: Text('Copied $copy')));
            },
            child: Text(
              '${unstarted ? 'No session started · ' : ''}'
              'Report saved: $file · Click to copy its id',
            ),
          ),
        ),
      ),
    );
  }

  /// Runs [action], noting it for a bug report unless it makes one. A failure
  /// shows in the workspace's banner.
  Future<void> run(WorkspaceAction action) async {
    if (action != WorkspaceAction.record &&
        action != WorkspaceAction.reportBug) {
      w.recorder.action('menu', {'item': action.name});
    }
    try {
      switch (action) {
        case WorkspaceAction.record:
          await _recordBug();
        case WorkspaceAction.reportBug:
          await _reportBug();
        case WorkspaceAction.reports:
          await showDialog<void>(
            context: _context,
            builder: (_) => BugReportsDialog(api: w.api, workspace: w),
          );
        case WorkspaceAction.servers:
          await showDialog<void>(
            context: _context,
            builder: (_) => AppServersDialog(api: w.api),
          );
        case WorkspaceAction.stored:
          await showDialog<void>(
            context: _context,
            builder: (_) => StoredDataDialog(api: w.api),
          );
        case WorkspaceAction.folders:
          await showDialog<void>(
            context: _context,
            builder: (_) => SharedFoldersDialog(api: w.api),
          );
        case WorkspaceAction.vpnSites:
          await showDialog<void>(
            context: _context,
            builder: (_) => VpnSitesDialog(sites: w.vpnSites!),
          );
        case WorkspaceAction.provider:
          await showDialog<void>(
            context: _context,
            builder: (_) => ProviderSettings(workspace: w),
          );
        case WorkspaceAction.bots:
          await showBots(_context, w, _onConversationChosen);
        case WorkspaceAction.projects:
          await showProjects(_context, w, _onConversationChosen);
        case WorkspaceAction.memory:
          await showDialog<void>(
            context: _context,
            builder: (_) =>
                MemoryDialog(workspace: w, onSelected: _onConversationChosen),
          );
        case WorkspaceAction.testCases:
          await showDialog<void>(
            context: _context,
            builder: (_) => TestCasesDialog(
              api: w.api,
              onChat: (id) async {
                await w.selectConversation(id);
                _onConversationChosen();
              },
            ),
          );
        case WorkspaceAction.forward:
          await showDialog<void>(
            context: _context,
            builder: (_) =>
                ForwardDialog(workspace: w, onSelected: _onConversationChosen),
          );
        case WorkspaceAction.library:
          await w.refreshApps();
          if (!_context.mounted) return;
          await showDialog<void>(
            context: _context,
            builder: (_) => AppLibrary(workspace: w),
          );
        case WorkspaceAction.updates:
          unawaited(_updates!.loadPreviews());
          await showDialog<void>(
            barrierDismissible: false,
            context: _context,
            builder: (_) => ListenableBuilder(
              listenable: w,
              builder: (_, _) => UpdateDialog(
                updates: _updates,
                busy: () => w.busy,
                install: () async {
                  if (w.busy) return;
                  await _updates.install(() async {
                    await w.api.checkIdleBeforeRestart(
                      w.deviceId,
                      w.windowId,
                      allowOffline:
                          _updates.returningToStable &&
                          w.api.origin != _updates.origin,
                    );
                    await _saveDraftNow();
                    await w.saveSession();
                  });
                },
              ),
            ),
          );
        case WorkspaceAction.reconnect:
          await w.start();
        case WorkspaceAction.chat:
          if (!_layout.open) _newConversationIfIdle();
          _layout.showChatOnly();
        case WorkspaceAction.tabLimits:
          await showDialog<void>(
            context: _context,
            builder: (_) => TabLimitsDialog(tabUnloading!),
          );
      }
    } catch (e) {
      w.error = e.toString();
      w.changed();
    }
  }
}

/// The owners whose settings the workspace menu shows; each one absent
/// leaves its entry out. `RelayApp` holds them.
abstract interface class MenuOwners {
  AppUpdates? get updates;

  /// Desktop only: what "Show tab memory" turns on.
  TabMemory? get tabMemory;

  /// The optional address switcher.
  AddressSwitching? get addressSwitching;

  /// What "Search tabs by meaning" reads and turns; the item shows only once
  /// Relay says it has meaning search set up.
  TabSearch? get tabSearch;

  /// Desktop only. What "Hide top bar" turns; while the menu is open the
  /// bars stay out.
  TopBarHiding? get topBar;

  /// Android only. What "Full screen" turns.
  FullScreen? get fullScreen;

  /// Android only. What "Show frame rate" turns.
  FrameRate? get frameRate;
}

/// One entry of the workspace menu, which the toolbar's dropdown and the
/// phone's Tools sheet each draw in their own way.
sealed class MenuEntry {
  const MenuEntry(this.label, this.icon);
  final String label;
  final IconData? icon;
}

/// An entry that runs [run], with a dot while [badge], as for a ready update.
final class MenuAction extends MenuEntry {
  const MenuAction(super.label, super.icon, this.run, {this.badge = false});
  final VoidCallback run;
  final bool badge;
}

/// One of a set of choices, such as a theme; [selected] marks the current
/// one.
final class MenuChoice extends MenuEntry {
  const MenuChoice(String label, this.selected, this.run) : super(label, null);
  final bool selected;
  final VoidCallback run;
}

/// A setting turned on or off. [value] is read whenever the entry is drawn,
/// and while it is null the entry is left out, as Search tabs by meaning is
/// before Relay has it set up.
final class MenuToggle extends MenuEntry {
  const MenuToggle(
    String label,
    this.value,
    this.turn, {
    this.listenable,
    this.shortcut,
  }) : super(label, null);
  final bool? Function() value;
  final ValueChanged<bool> turn;

  /// What changes [value] from elsewhere, so a shown entry follows it.
  final Listenable? listenable;
  final MenuSerializableShortcut? shortcut;
}

/// Settings of one kind, opened from the menu: [parts], each set apart.
final class MenuSubmenu extends MenuEntry {
  const MenuSubmenu(super.label, super.icon, this.parts);
  final List<List<MenuEntry>> parts;
}

/// Draws [entry] with [builder] as it stands: again when its listenable
/// changes and after a turn, and not at all while its value is unknown.
class MenuToggleView extends StatefulWidget {
  const MenuToggleView(this.entry, this.builder, {super.key});
  final MenuToggle entry;
  final Widget Function(bool on, ValueChanged<bool> turn) builder;

  @override
  State<MenuToggleView> createState() => _MenuToggleViewState();
}

class _MenuToggleViewState extends State<MenuToggleView> {
  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: Listenable.merge([?widget.entry.listenable]),
    builder: (context, _) {
      final on = widget.entry.value();
      if (on == null) return const SizedBox.shrink();
      // A turn that notifies nothing, such as Show tab memory, still
      // redraws while the entry shows.
      return widget.builder(on, (on) {
        widget.entry.turn(on);
        if (mounted) setState(() {});
      });
    },
  );
}

/// The workspace menu's entries in groups, most used first, each with its
/// label: the toolbar's dropdown ([WorkspaceMenu]) and, as tiles without
/// the labels, the phone's Tools sheet. Settings of one kind go in a
/// submenu, so the menu itself stays short.
class WorkspaceMenuItems {
  WorkspaceMenuItems(
    this.actions,
    this.workspace,
    this.owners,
    this.themeMode,
    this.onThemeMode,
  );
  final ShellActions actions;
  final Workspace workspace;
  final MenuOwners owners;
  final ThemeMode themeMode;
  final ValueChanged<ThemeMode> onThemeMode;

  Workspace get w => workspace;

  /// The menu has opened: reads meaning search's setting, so a change from
  /// another device shows, and keeps hidden bars out.
  void opened() {
    owners.tabSearch?.readMeaning();
    owners.topBar?.hold(WorkspaceMenu, true);
  }

  /// The menu has closed.
  void closed() => owners.topBar?.hold(WorkspaceMenu, false);

  /// The entries in groups, as the workspace stands now.
  List<({String? label, List<MenuEntry> items})> groups() {
    MenuEntry action(WorkspaceAction action, String label, IconData icon) =>
        MenuAction(label, icon, () => actions.run(action));
    return [
      (
        label: 'WORKSPACE',
        items: [
          action(
            WorkspaceAction.library,
            'App library',
            Icons.grid_view_rounded,
          ),
          action(WorkspaceAction.bots, 'Bots', Icons.smart_toy_outlined),
          action(WorkspaceAction.projects, 'Projects', projectIcon),
          action(WorkspaceAction.memory, 'Memory', Icons.bookmarks_outlined),
          // Not on the phone yet.
          if (defaultTargetPlatform != TargetPlatform.android)
            action(
              WorkspaceAction.testCases,
              'Test cases',
              Icons.fact_check_outlined,
            ),
          action(WorkspaceAction.servers, 'App servers', Icons.dns_outlined),
          action(
            WorkspaceAction.folders,
            'Shared folders',
            Icons.folder_outlined,
          ),
          if (w.vpnSites != null)
            action(
              WorkspaceAction.vpnSites,
              'VPN sites',
              Icons.vpn_lock_outlined,
            ),
        ],
      ),
      (
        label: 'CONNECTION',
        items: [
          action(
            WorkspaceAction.provider,
            'Provider and model',
            Icons.tune_rounded,
          ),
          action(WorkspaceAction.reconnect, 'Reconnect', Icons.refresh_rounded),
        ],
      ),
      (
        label: null,
        items: [
          action(
            WorkspaceAction.chat,
            'Chat only',
            Icons.chat_bubble_outline_rounded,
          ),
          MenuSubmenu('Appearance', Icons.contrast_rounded, [
            [
              for (final (mode, label) in const [
                (ThemeMode.system, 'System'),
                (ThemeMode.light, 'Light'),
                (ThemeMode.dark, 'Dark'),
              ])
                MenuChoice(label, themeMode == mode, () => onThemeMode(mode)),
            ],
            if (owners.topBar case final topBar?)
              [
                MenuToggle(
                  'Hide top bar',
                  () => topBar.on,
                  topBar.turn,
                  listenable: topBar,
                  shortcut: RelayKey.hideTopBar.activator,
                ),
              ],
            if (owners.fullScreen case final fullScreen?)
              [
                MenuToggle(
                  'Full screen',
                  () => fullScreen.on,
                  fullScreen.turn,
                  listenable: fullScreen,
                ),
                if (owners.frameRate case final rate?)
                  MenuToggle(
                    'Show frame rate',
                    () => rate.on,
                    rate.turn,
                    listenable: rate,
                  ),
              ],
          ]),
          MenuSubmenu('Tabs', Icons.tab_outlined, [
            [
              MenuToggle(
                'Newest tab first',
                () => w.newestTabFirst,
                w.setNewestTabFirst,
              ),
              if (owners.addressSwitching case final experiment?)
                MenuToggle(
                  'Address switching (experimental)',
                  () => experiment.on,
                  experiment.turn,
                ),
              if (owners.tabSearch case final search?)
                MenuToggle(
                  'Search tabs by meaning',
                  () => search.meaningOn,
                  search.turnMeaning,
                  listenable: search,
                ),
              if (actions.tabUnloading != null)
                action(
                  WorkspaceAction.tabLimits,
                  'Tab limits…',
                  Icons.memory_rounded,
                ),
            ],
          ]),
          action(WorkspaceAction.stored, 'Stored data', Icons.storage_rounded),
          if (owners.updates case final updates?)
            MenuAction(
              updates.ready ? 'Update ready' : 'Updates',
              Icons.system_update_alt_rounded,
              () => actions.run(WorkspaceAction.updates),
              badge: updates.ready,
            ),
        ],
      ),
      (
        label: 'DEVELOPMENT',
        items: [
          action(WorkspaceAction.reports, 'Reports', Icons.bug_report_outlined),
          if (owners.tabMemory case final tabMemory?)
            MenuToggle('Show tab memory', () => tabMemory.on, tabMemory.show),
        ],
      ),
    ];
  }
}

/// The toolbar's workspace menu: [items] in a dropdown, groups apart, with
/// a dot while an update is ready.
class WorkspaceMenu extends StatelessWidget {
  const WorkspaceMenu(this.items, {super.key});
  final WorkspaceMenuItems items;

  @override
  Widget build(BuildContext context) => MenuAnchor(
    animated: !MediaQuery.disableAnimationsOf(context),
    onOpen: items.opened,
    onClose: items.closed,
    builder: (context, controller, child) => IconButton(
      tooltip: 'Workspace menu',
      onPressed: () =>
          controller.isOpen ? controller.close() : controller.open(),
      icon: Badge(
        isLabelVisible: items.owners.updates?.ready ?? false,
        child: const Icon(Icons.more_vert),
      ),
    ),
    menuChildren: [
      for (final (index, group) in items.groups().indexed) ...[
        if (index > 0)
          const Padding(
            padding: EdgeInsets.symmetric(vertical: 5),
            child: Divider(),
          ),
        if (group.label case final label?) MenuLabel(label),
        ...group.items.map(_item),
      ],
    ],
  );

  static Widget _item(MenuEntry entry) => switch (entry) {
    MenuAction(:final label, :final icon, :final run, :final badge) =>
      MenuItemButton(
        leadingIcon: Badge(isLabelVisible: badge, child: Icon(icon, size: 17)),
        onPressed: run,
        child: Text(label),
      ),
    MenuChoice(:final label, :final selected, :final run) => MenuItemButton(
      leadingIcon: Icon(selected ? Icons.check : null, size: 16),
      onPressed: run,
      child: Text(label),
    ),
    MenuToggle() => MenuToggleView(
      entry,
      (on, turn) => CheckboxMenuButton(
        value: on,
        onChanged: (value) => turn(value!),
        shortcut: entry.shortcut,
        child: Text(entry.label),
      ),
    ),
    MenuSubmenu(:final label, :final icon, :final parts) => SubmenuButton(
      leadingIcon: Icon(icon, size: 17),
      menuChildren: [
        for (final (index, part) in parts.indexed) ...[
          if (index > 0) const Divider(),
          ...part.map(_item),
        ],
      ],
      child: Text(label),
    ),
  };
}

/// A menu item that runs [action], disabled unless [enabled].
Widget actionItem(
  ShellActions actions,
  WorkspaceAction action,
  String label,
  IconData icon, {
  bool enabled = true,
}) => MenuItemButton(
  leadingIcon: Icon(icon, size: 17),
  onPressed: enabled ? () => actions.run(action) : null,
  child: Text(label),
);
