import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'android_full_screen.dart';
import 'app_library.dart';
import 'app_servers.dart';
import 'app_updates.dart';
import 'bug_reports.dart';
import 'chat_dock.dart';
import 'provider_settings.dart';
import 'relay_keys.dart';
import 'shared_folders.dart';
import 'stored_data.dart';
import 'tab_memory.dart';
import 'tab_search.dart';
import 'address_switching.dart';
import 'tab_unloading.dart';
import 'top_bar_hiding.dart';
import 'vpn_sites.dart';
import 'window_capture.dart';
import 'workspace.dart';
import 'workspace_dialogs.dart';
import 'workspace_style.dart';

/// What the workspace menu and the shell's other controls run. Bug
/// recordings name each use by [name] (except `record`), so names never
/// change.
enum WorkspaceAction {
  record,
  reports,
  servers,
  stored,
  folders,
  provider,
  bots,
  memory,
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

  Future<void> _recordBug() async {
    if (!w.recorder.recording) {
      w.recorder.start();
      w.recorder.focus(w.focusedPage?.appId, w.focusedPage?.id, phase: 'start');
      return;
    }
    // Another click while a report is captured or asked about does nothing;
    // a second capture would clear the first one's page pictures.
    if (_reportingBug) return;
    _reportingBug = true;
    // The recording goes on while the user describes the bug; this marks
    // where the reproduction ended.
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
      if (!_context.mounted) return;
      final size = MediaQuery.sizeOf(_context);
      // Release builds strip Size.toString, so write the numbers out.
      final window = '${size.width.round()} × ${size.height.round()}';
      ({String id, String file})? saved;
      var category = 'bug';
      final discard = await showDialog<bool>(
        context: _context,
        builder: (_) => ReportDialog(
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
        if (_context.mounted) {
          _showSavedReport(category, result.id, result.file);
        }
      } else if (discard == true) {
        w.recorder.stop();
      } else {
        w.recorder.resume();
      }
    } finally {
      _reportingBug = false;
    }
  }

  // A click on the notice copies the id in a form to paste into a request.
  void _showSavedReport(String category, String id, String file) {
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
            child: Text('Report saved: $file · Click to copy its id'),
          ),
        ),
      ),
    );
  }

  /// Runs [action], noting it in a bug recording unless it is
  /// [WorkspaceAction.record]. A failure shows in the workspace's banner.
  Future<void> run(WorkspaceAction action) async {
    if (action != WorkspaceAction.record) {
      w.recorder.action('menu', {'item': action.name});
    }
    try {
      switch (action) {
        case WorkspaceAction.record:
          await _recordBug();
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
        case WorkspaceAction.memory:
          await showDialog<void>(
            context: _context,
            builder: (_) =>
                MemoryDialog(workspace: w, onSelected: _onConversationChosen),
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

  /// Desktop only. The optional address switcher.
  AddressSwitching? get addressSwitching;

  /// What "Search tabs by meaning" reads and turns; the item shows only once
  /// Relay says it has meaning search set up.
  TabSearch? get tabSearch;

  /// Desktop only. What "Hide top bar" turns; while the menu is open the
  /// bars stay out.
  TopBarHiding? get topBar;

  /// Android only. What "Full screen" turns.
  FullScreen? get fullScreen;
}

/// The workspace menu's entries in groups, most used first, each with its
/// label: the toolbar's dropdown ([WorkspaceMenu]) and, read bottom-up, the
/// phone's Tools sheet. Settings of one kind go in a submenu, so the menu
/// itself stays short.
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

  /// The entries in groups. Each entry hands its work to [choose], which
  /// runs it at once unless given: the Tools sheet closes itself first.
  List<({String? label, List<Widget> items})> groups({
    void Function(VoidCallback work) choose = _now,
  }) {
    Widget action(WorkspaceAction action, String label, IconData icon) =>
        MenuItemButton(
          leadingIcon: Icon(icon, size: 17),
          onPressed: () => choose(() => actions.run(action)),
          child: Text(label),
        );
    Widget check(bool value, ValueChanged<bool> turn, String label) =>
        CheckboxMenuButton(
          value: value,
          onChanged: (value) => choose(() => turn(value!)),
          child: Text(label),
        );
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
          action(WorkspaceAction.memory, 'Memory', Icons.bookmarks_outlined),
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
          SubmenuButton(
            leadingIcon: const Icon(Icons.contrast_rounded, size: 17),
            menuChildren: [
              for (final (mode, label) in const [
                (ThemeMode.system, 'System'),
                (ThemeMode.light, 'Light'),
                (ThemeMode.dark, 'Dark'),
              ])
                MenuItemButton(
                  leadingIcon: Icon(
                    themeMode == mode ? Icons.check : null,
                    size: 16,
                  ),
                  onPressed: () => choose(() => onThemeMode(mode)),
                  child: Text(label),
                ),
              if (owners.topBar case final topBar?) ...[
                const Divider(),
                ListenableBuilder(
                  listenable: topBar,
                  builder: (_, _) => CheckboxMenuButton(
                    value: topBar.on,
                    onChanged: (value) => choose(() => topBar.turn(value!)),
                    shortcut: RelayKey.hideTopBar.activator,
                    child: const Text('Hide top bar'),
                  ),
                ),
              ],
              if (owners.fullScreen case final fullScreen?) ...[
                const Divider(),
                ListenableBuilder(
                  listenable: fullScreen,
                  builder: (_, _) =>
                      check(fullScreen.on, fullScreen.turn, 'Full screen'),
                ),
              ],
            ],
            child: const Text('Appearance'),
          ),
          SubmenuButton(
            leadingIcon: const Icon(Icons.tab_outlined, size: 17),
            menuChildren: [
              check(w.newestTabFirst, w.setNewestTabFirst, 'Newest tab first'),
              if (owners.addressSwitching case final experiment?)
                check(
                  experiment.on,
                  experiment.turn,
                  'Address switching (experimental)',
                ),
              if (owners.tabSearch case final search?)
                ListenableBuilder(
                  listenable: search,
                  builder: (_, _) => switch (search.meaningOn) {
                    final on? => check(
                      on,
                      search.turnMeaning,
                      'Search tabs by meaning',
                    ),
                    null => const SizedBox.shrink(),
                  },
                ),
              if (actions.tabUnloading != null)
                action(
                  WorkspaceAction.tabLimits,
                  'Tab limits…',
                  Icons.memory_rounded,
                ),
            ],
            child: const Text('Tabs'),
          ),
          action(WorkspaceAction.stored, 'Stored data', Icons.storage_rounded),
          if (owners.updates case final updates?)
            MenuItemButton(
              leadingIcon: Badge(
                isLabelVisible: updates.ready,
                child: const Icon(Icons.system_update_alt_rounded, size: 17),
              ),
              onPressed: () =>
                  choose(() => actions.run(WorkspaceAction.updates)),
              child: Text(updates.ready ? 'Update ready' : 'Updates'),
            ),
        ],
      ),
      (
        label: 'DEVELOPMENT',
        items: [
          action(WorkspaceAction.reports, 'Reports', Icons.bug_report_outlined),
          if (owners.tabMemory case final tabMemory?)
            // Redraws its own check mark while the menu still shows it: a
            // menu item acts after the frame that closes the menu.
            StatefulBuilder(
              builder: (context, setState) => check(tabMemory.on, (on) {
                tabMemory.show(on);
                if (context.mounted) setState(() {});
              }, 'Show tab memory'),
            ),
        ],
      ),
    ];
  }

  static void _now(VoidCallback work) => work();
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
        ...group.items,
      ],
    ],
  );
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
