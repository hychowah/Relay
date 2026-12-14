// Unloads tabs off screen to free memory: a Browser tab left silent for 30
// minutes, and the tabs past the limits the user sets in "Tab limits…",
// least recently used first.
import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'address_switching.dart';
import 'page_surface.dart';
import 'tab_memory.dart';
import 'workspace.dart';
import 'workspace_dialogs.dart';

/// The tab limits saved on this device; null turns a limit off.
typedef TabLimits = ({int? tabs, int? megabytes});

/// Unloads loaded tabs off screen, least recently used first, by three
/// rules: a Browser tab off screen and silent for [silentFor]; more loaded
/// tabs than [limits].tabs; or, where a memory reader is given (desktop),
/// loaded pages using more than [limits].megabytes, counting a shared web
/// process once and leaving out Relay's own window. Android has no memory
/// reader: its WebView may run all the app's pages in one sandboxed process,
/// so no page's own memory can be read. Tabs on screen, and Browser tabs
/// playing sound, never unload; an unloaded tab stays in the strip and loads
/// again when shown. Each unload first awaits beforeUnload, while the tab
/// still has its page. Create after the workspace; dispose before it.
class TabUnloading {
  TabUnloading(
    this._w,
    this._prefs, {
    this.silentFor = const Duration(minutes: 30),
    this._readMemory,
    this._beforeUnload,
    this.addressSwitching,
  }) {
    _limits = (
      tabs: _prefs.getInt(_tabsKey),
      megabytes: _prefs.getInt(_memoryKey),
    );
    final step = silentFor < const Duration(minutes: 1)
        ? silentFor
        : const Duration(minutes: 1);
    _silenceTimer = Timer.periodic(step, (_) => unawaited(_unloadSilent(step)));
    _w.addListener(_changed);
    _follow();
  }

  static const _tabsKey = 'maxLoadedTabs', _memoryKey = 'maxTabMemoryMB';
  final Workspace _w;
  final AddressSwitching? addressSwitching;
  final SharedPreferences _prefs;

  /// A Browser tab off screen and silent this long unloads.
  final Duration silentFor;
  Future<MemoryReading> Function(Iterable<PageSurface>)? _readMemory;
  // Runs just before a tab unloads, while it still has its page.
  final Future<void> Function(WorkspaceTab)? _beforeUnload;
  late TabLimits _limits;
  late final Timer _silenceTimer;
  Timer? _memoryTimer;
  bool _sweeping = false, _applying = false, _again = false, _queued = false;
  bool _measure = false, _disposed = false;
  // How long each tab has been silent since the use stamp it was seen with.
  final _silent = Expando<({int used, Duration time})>();

  TabLimits get limits => _limits;

  /// Whether this device reads its pages' memory, so a memory limit applies.
  bool get readsMemory => _readMemory != null;

  /// Saves [limits] on this device and applies them at once.
  Future<void> setLimits(TabLimits limits) async {
    _limits = limits;
    _follow();
    for (final (key, value) in [
      (_tabsKey, limits.tabs),
      (_memoryKey, limits.megabytes),
    ]) {
      value == null
          ? await _prefs.remove(key)
          : await _prefs.setInt(key, value);
    }
  }

  // Reads memory every ten seconds while a memory limit applies, and
  // applies both limits now.
  void _follow() {
    _memoryTimer?.cancel();
    _memoryTimer = readsMemory && _limits.megabytes != null
        ? Timer.periodic(
            const Duration(seconds: 10),
            (_) => _apply(measure: true),
          )
        : null;
    _apply(measure: true);
  }

  // A workspace change may load a tab: check the count once the change has
  // been heard, not while the workspace notifies.
  void _changed() {
    if (_limits.tabs == null || _queued) return;
    _queued = true;
    scheduleMicrotask(() {
      _queued = false;
      _apply();
    });
  }

  /// Unloads tabs past the tab limit, and with [measure] past the memory
  /// limit too. One run at a time; a call during a run runs again after it.
  void _apply({bool measure = false}) {
    if (_disposed) return;
    _measure |= measure;
    if (_applying) {
      _again = true;
      return;
    }
    _applying = true;
    final measuring = _measure;
    _measure = false;
    unawaited(
      _applyLimits(measuring).whenComplete(() {
        _applying = false;
        if (_again) {
          _again = false;
          _apply();
        }
      }),
    );
  }

  Future<void> _applyLimits(bool measure) async {
    final loaded = [for (final tab in _w.tabs) ?tab.page];
    final maxTabs = _limits.tabs, maxMegabytes = _limits.megabytes;
    var extraTabs = maxTabs == null ? 0 : loaded.length - maxTabs;
    var extraBytes = 0;
    final pages = <PageSurface, PageMemory>{};
    if (_readMemory case final read? when measure && maxMegabytes != null) {
      try {
        pages.addAll((await read(loaded)).pages);
        extraBytes = memoryOf(pages.values) - (maxMegabytes << 20);
      } catch (_) {
        // A runner without the native reading.
        _readMemory = null;
        _memoryTimer?.cancel();
      }
    }
    for (final tab in _w.unloadable) {
      if (_disposed || (extraTabs <= 0 && extraBytes <= 0)) return;
      // Another rule, or the agent, may have taken its page meanwhile.
      final page = tab.page, used = tab.used;
      if (await _keepLoaded(tab) || tab.used != used) continue;
      await _beforeUnload?.call(tab);
      if (_disposed || tab.used != used || !_w.unload(tab)) continue;
      extraTabs--;
      final use = pages.remove(page);
      if (use != null && !pages.values.any((p) => p.process == use.process)) {
        extraBytes -= use.bytes;
      }
    }
  }

  /// Asks each off-screen loaded Browser tab every [step] whether it plays
  /// sound, counts the time it has been off screen and silent, and unloads
  /// it after [silentFor]. Time the computer sleeps does not count.
  Future<void> _unloadSilent(Duration step) async {
    if (_sweeping || _disposed) return;
    _sweeping = true;
    try {
      for (final tab in _w.unloadable) {
        if (!tab.isBrowser) continue;
        final used = tab.used;
        final keep = await _keepLoaded(tab);
        // The user may have shown the tab meanwhile.
        if (_disposed || tab.used != used) continue;
        final seen = _silent[tab];
        final time = keep
            ? Duration.zero
            : (seen?.used == used ? seen!.time : Duration.zero) + step;
        _silent[tab] = (used: used, time: time);
        if (time < silentFor) continue;
        await _beforeUnload?.call(tab);
        if (!_disposed && tab.used == used) _w.unload(tab);
      }
    } finally {
      _sweeping = false;
    }
  }

  Future<bool> _keepLoaded(WorkspaceTab tab) async {
    final browser = tab.page?.browser;
    if (addressSwitching?.on == true && browser != null) {
      try {
        if (await browser.hasEdits().timeout(const Duration(seconds: 2))) {
          return true;
        }
      } catch (_) {
        return true;
      }
    }
    return _playing(tab);
  }

  static Future<bool> _playing(WorkspaceTab tab) async =>
      await tab.page?.browser
          ?.playing()
          .timeout(const Duration(seconds: 2))
          .catchError((_) => false) ??
      false;

  void dispose() {
    _disposed = true;
    _silenceTimer.cancel();
    _memoryTimer?.cancel();
    _w.removeListener(_changed);
  }
}

/// Sets the most loaded tabs and, where Relay reads memory, the most memory
/// their pages may use; a blank field turns a limit off.
class TabLimitsDialog extends StatefulWidget {
  const TabLimitsDialog(this.unloading, {super.key});
  final TabUnloading unloading;
  @override
  State<TabLimitsDialog> createState() => _TabLimitsDialogState();
}

class _TabLimitsDialogState extends State<TabLimitsDialog> {
  late final tabs = TextEditingController(
    text: '${widget.unloading.limits.tabs ?? ''}',
  );
  late final memory = TextEditingController(
    text: switch (widget.unloading.limits.megabytes) {
      final mb? => _gigabytes(mb),
      null => '',
    },
  );
  String? error;

  static String _gigabytes(int megabytes) {
    final text = (megabytes / 1024).toStringAsFixed(2);
    return text.replaceFirst(RegExp(r'\.?0+$'), '');
  }

  Future<void> _save() async {
    final tabText = tabs.text.trim(), memoryText = memory.text.trim();
    final most = tabText.isEmpty ? null : int.tryParse(tabText);
    final gigabytes = memoryText.isEmpty ? null : double.tryParse(memoryText);
    final megabytes = gigabytes == null || !gigabytes.isFinite
        ? null
        : (gigabytes * 1024).round();
    if (tabText.isNotEmpty && (most == null || most < 1)) {
      setState(() => error = 'Loaded tabs must be a whole number from 1.');
      return;
    }
    // Up to a million GB, so the limit in bytes stays a valid number.
    if (memoryText.isNotEmpty &&
        (megabytes == null || megabytes < 1 || megabytes > 1 << 30)) {
      setState(() => error = 'Memory must be a number of GB above 0.');
      return;
    }
    await widget.unloading.setLimits((tabs: most, megabytes: megabytes));
    if (mounted) Navigator.pop(context);
  }

  @override
  void dispose() {
    tabs.dispose();
    memory.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => WorkspaceDialog(
    title: 'Tab limits',
    actions: [FilledButton(onPressed: _save, child: const Text('Save'))],
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        const Text(
          'Past a limit, Relay unloads the tab you used longest ago. It stays '
          'in the tab strip and loads again when you open it. Leave a field '
          'empty for no limit.',
        ),
        TextField(
          controller: tabs,
          keyboardType: TextInputType.number,
          inputFormatters: [FilteringTextInputFormatter.digitsOnly],
          decoration: const InputDecoration(labelText: 'Most loaded tabs'),
        ),
        if (widget.unloading.readsMemory)
          TextField(
            controller: memory,
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            inputFormatters: [
              FilteringTextInputFormatter.allow(RegExp(r'[0-9.]')),
            ],
            decoration: const InputDecoration(
              labelText: 'Most memory for all tabs (GB)',
            ),
          ),
        if (error != null)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Text(
              error!,
              style: TextStyle(color: Theme.of(context).colorScheme.error),
            ),
          ),
      ],
    ),
  );
}
