// Unloads tabs off screen to free memory: a Browser tab left silent for 30
// minutes, and the tabs past the limits the user sets in "Tab limits…",
// least recently used first. Past that dialog's open-tab limit it closes
// them instead.
import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'pages/pages.dart';
import 'split_layout.dart';
import 'tab_memory.dart';
import 'workspace.dart';
import 'workspace_dialogs.dart';

/// The tab limits saved on this device; null turns a limit off.
typedef TabLimits = ({int? open, int? loaded, int? megabytes});

/// Unloads loaded tabs off screen, least recently used first, by three
/// rules: a Browser tab off screen and silent for [silentFor]; more loaded
/// tabs than [limits].loaded; or, where a memory reader is given (desktop),
/// loaded pages using more than [limits].megabytes, counting a shared web
/// process once and leaving out Relay's own window. Android has no memory
/// reader: its WebView may run all the app's pages in one sandboxed process,
/// so no page's own memory can be read. Tabs on screen, and Browser tabs
/// playing sound, never unload; those playing off screen take no place
/// under the limits. An unloaded tab stays in the strip and loads again when
/// shown. Each unload first awaits beforeUnload, while the tab still has its
/// page.
///
/// With more tabs in the strip than [limits].open, it closes them, least
/// recently used first, except tabs on screen, in a split or playing sound,
/// and those keepOpen keeps (a tab with a number key). Create after the
/// workspace; dispose before it.
class TabUnloading {
  TabUnloading(
    this._w,
    this._prefs, {
    this.silentFor = const Duration(minutes: 30),
    this._readMemory,
    this._beforeUnload,
    this._keepOpen,
  }) {
    _limits = (
      open: _prefs.getInt(_openKey),
      loaded: _prefs.getInt(_tabsKey),
      megabytes: _prefs.getInt(_memoryKey),
    );
    final step = silentFor < const Duration(minutes: 1)
        ? silentFor
        : const Duration(minutes: 1);
    _silenceTimer = Timer.periodic(step, (_) => unawaited(_unloadSilent(step)));
    _w.addListener(_changed);
    _follow();
  }

  static const _openKey = 'maxOpenTabs',
      _tabsKey = 'maxLoadedTabs',
      _memoryKey = 'maxTabMemoryMB';
  final Workspace _w;
  final SharedPreferences _prefs;

  /// A Browser tab off screen and silent this long unloads.
  final Duration silentFor;
  Future<MemoryReading> Function(Iterable<PageSurface>)? _readMemory;
  // Runs just before a tab unloads, while it still has its page.
  final Future<void> Function(WorkspaceTab)? _beforeUnload;
  final bool Function(WorkspaceTab)? _keepOpen;
  late TabLimits _limits;
  late final Timer _silenceTimer;
  Timer? _memoryTimer;
  _Check? _running;
  bool _sweeping = false, _applying = false, _again = false, _queued = false;
  bool _measure = false, _disposed = false;
  // How long each tab has been silent since the use stamp it was seen with.
  final _silent = Expando<({int used, Duration time})>();

  TabLimits get limits => _limits;

  /// Whether this device reads its pages' memory, so a memory limit applies.
  bool get readsMemory => _readMemory != null;

  /// The tabs in the strip, as the open-tab limit counts them: a split's
  /// own entry does not count; its panes do.
  int get openTabs => _w.tabs.where((tab) => tab is! SplitTab).length;

  /// Saves [limits] on this device and applies them at once.
  Future<void> setLimits(TabLimits limits) async {
    _limits = limits;
    _follow();
    for (final (key, value) in [
      (_openKey, limits.open),
      (_tabsKey, limits.loaded),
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

  // A workspace change may open or load a tab: check the counts once the
  // change has been heard, not while the workspace notifies.
  void _changed() {
    if ((_limits.open == null && _limits.loaded == null) || _queued) return;
    _queued = true;
    scheduleMicrotask(() {
      _queued = false;
      _apply();
    });
  }

  /// Closes tabs past the open-tab limit, unloads tabs past the loaded-tab
  /// limit, and with [measure] past the memory limit too. One run at a time;
  /// a call during a run runs again after it.
  void _apply({bool measure = false}) {
    if (_disposed) return;
    _measure |= measure;
    if (_applying) {
      _again = true;
      if (_running case final run? when measure) {
        _w.recorder.add('tab limits', {
          'still running ms': DateTime.now()
              .difference(run.started)
              .inMilliseconds,
        });
      }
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
    final check = _Check(DateTime.now());
    _running = check;
    try {
      await _unloadExtra(measure, check);
    } finally {
      _running = null;
    }
    if (!_disposed && (measure || check.over)) _record(check);
  }

  Future<void> _unloadExtra(bool measure, _Check check) async {
    await _closeExtra();
    final loaded = [for (final tab in _w.tabs) ?tab.page];
    final maxTabs = _limits.loaded, maxMegabytes = _limits.megabytes;
    var extraTabs = maxTabs == null ? 0 : loaded.length - maxTabs;
    var measured = false;
    final pages = <PageSurface, PageMemory>{};
    check.loaded = [
      for (final tab in _w.tabs)
        if (tab.page case final page?) (tab, page),
    ];
    check.shown.addAll(_w.shownTabs);
    if (_readMemory case final read? when measure && maxMegabytes != null) {
      try {
        pages.addAll((await read(loaded)).pages);
        check.memory.addAll(pages);
        measured = true;
      } catch (e) {
        // A runner without the native reading.
        check.failure = '$e';
        _readMemory = null;
        _memoryTimer?.cancel();
      }
    }
    int bytesOver() =>
        measured ? memoryOf(pages.values) - (maxMegabytes! << 20) : 0;
    if (extraTabs <= 0 && bytesOver() <= 0) return;
    check.over = true;
    // Tabs held loaded take no place under the limits. Otherwise, with held
    // tabs past a limit, every other tab would unload as soon as it is left.
    final unloadable = _w.unloadable, held = <WorkspaceTab>{};
    final uses = {for (final tab in unloadable) tab: tab.used};
    for (final tab in unloadable) {
      if (_disposed) return;
      check.outcome[tab] = 'kept';
      if (!await _playing(tab)) continue;
      check.outcome[tab] = 'playing';
      held.add(tab);
      extraTabs--;
      pages.remove(tab.page);
    }
    var extraBytes = bytesOver();
    check.counted = measured ? memoryOf(pages.values) : null;
    for (final tab in unloadable) {
      if (_disposed || (extraTabs <= 0 && extraBytes <= 0)) return;
      // Another rule, or the agent, may have taken its page meanwhile.
      final page = tab.page, used = uses[tab];
      if (held.contains(tab)) continue;
      if (tab.used != used) {
        check.outcome[tab] = 'used meanwhile';
        continue;
      }
      await _beforeUnload?.call(tab);
      if (_disposed || tab.used != used || !_w.unload(tab)) {
        check.outcome[tab] = 'unload refused';
        continue;
      }
      check.outcome[tab] = 'unloaded';
      extraTabs--;
      final use = pages.remove(page);
      if (use != null && !pages.values.any((p) => p.process == use.process)) {
        extraBytes -= use.bytes;
      }
    }
  }

  // Diagnostic, for a bug report: notes what one check of the
  // limits saw and did with each loaded tab.
  void _record(_Check check) {
    final recorder = _w.recorder;
    if (!recorder.noting) return;
    int mb(int bytes) => bytes >> 20;
    recorder.add('tab limits', {
      'limits': {
        'open': _limits.open,
        'loaded': _limits.loaded,
        'memoryMB': _limits.megabytes,
      },
      'took ms': DateTime.now().difference(check.started).inMilliseconds,
      'reading': check.failure ?? (check.memory.isEmpty ? 'none' : 'read'),
      'all pages MB': mb(memoryOf(check.memory.values)),
      if (check.counted case final counted?) 'counted MB': mb(counted),
      'over': check.over,
      'tabs': [
        for (final (tab, page) in check.loaded)
          {
            'title': tab.title,
            if (check.memory[page] case final use?) ...{
              'MB': mb(use.bytes),
              'process': use.process,
            },
            'state':
                check.outcome[tab] ??
                (check.shown.contains(tab)
                    ? 'on screen'
                    : check.over
                    ? 'loading'
                    : 'under limits'),
          },
      ],
    });
  }

  // Closes tabs past the open-tab limit, used longest ago first. Tabs used
  // equally long ago, as restored tabs not yet shown are, close from the
  // strip's older end. Waits for the start's restore of the saved tabs.
  Future<void> _closeExtra() async {
    final most = _limits.open;
    if (most == null || !_w.restoreTried || openTabs <= most) return;
    final strip = _w.newestTabFirst ? _w.tabs.reversed.toList() : _w.tabs;
    final place = {for (final (index, tab) in strip.indexed) tab: index};
    final closable = _w.tabs.where(_mayClose).toList()
      ..sort(
        (a, b) => a.used != b.used ? a.used - b.used : place[a]! - place[b]!,
      );
    for (final tab in closable) {
      if (_disposed || openTabs <= most) return;
      final used = tab.used;
      // The user may have shown it, or the agent read it, meanwhile.
      if (await _playing(tab) || tab.used != used || !_mayClose(tab)) {
        continue;
      }
      if (!_disposed) _w.closeTab(tab);
    }
  }

  bool _mayClose(WorkspaceTab tab) =>
      tab is! SplitTab &&
      _w.tabs.contains(tab) &&
      !_w.shownTabs.contains(tab) &&
      !_w.tabs.any(
        (split) => split is SplitTab && split.layout.contains(tab),
      ) &&
      _keepOpen?.call(tab) != true;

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
        final keep = await _playing(tab);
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

/// Sets the most open tabs, the most loaded tabs and, where Relay reads
/// memory, the most memory their pages may use; a blank field turns a limit
/// off.
class TabLimitsDialog extends StatefulWidget {
  const TabLimitsDialog(this.unloading, {super.key});
  final TabUnloading unloading;
  @override
  State<TabLimitsDialog> createState() => _TabLimitsDialogState();
}

class _TabLimitsDialogState extends State<TabLimitsDialog> {
  late final open = TextEditingController(
    text: '${widget.unloading.limits.open ?? ''}',
  );
  late final tabs = TextEditingController(
    text: '${widget.unloading.limits.loaded ?? ''}',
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

  // How many tabs saving would close now; at most, as tabs that may not
  // close stay open.
  int get _closing => switch (int.tryParse(open.text.trim())) {
    final most? when most > 0 => widget.unloading.openTabs - most,
    _ => 0,
  };

  Future<void> _save() async {
    final openText = open.text.trim();
    final tabText = tabs.text.trim(), memoryText = memory.text.trim();
    final mostOpen = openText.isEmpty ? null : int.tryParse(openText);
    final most = tabText.isEmpty ? null : int.tryParse(tabText);
    final gigabytes = memoryText.isEmpty ? null : double.tryParse(memoryText);
    final megabytes = gigabytes == null || !gigabytes.isFinite
        ? null
        : (gigabytes * 1024).round();
    if (openText.isNotEmpty && (mostOpen == null || mostOpen < 1)) {
      setState(() => error = 'Open tabs must be a whole number from 1.');
      return;
    }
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
    await widget.unloading.setLimits((
      open: mostOpen,
      loaded: most,
      megabytes: megabytes,
    ));
    if (mounted) Navigator.pop(context);
  }

  @override
  void dispose() {
    open.dispose();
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
      spacing: 20,
      children: [
        const Text(
          'Past a limit, Relay closes or unloads the tab you used longest '
          'ago. Leave a box empty for no limit.',
        ),
        _limit(
          name: 'Open tabs',
          effect:
              'Closes extra tabs, but none on screen, in a split, playing '
              'sound or with a number key.',
          warning: _closing > 0
              ? 'Saving closes up to $_closing of your '
                    '${widget.unloading.openTabs} tabs now.'
              : null,
          controller: open,
        ),
        _limit(
          name: 'Loaded tabs',
          effect:
              'Unloads extra tabs. They stay in the tab strip and load again '
              'when you open them.',
          controller: tabs,
        ),
        if (widget.unloading.readsMemory)
          _limit(
            name: 'Memory for all tabs',
            effect: 'Unloads tabs in the same way until the rest fit.',
            controller: memory,
            unit: 'GB',
          ),
        if (error != null)
          Text(
            error!,
            style: TextStyle(color: Theme.of(context).colorScheme.error),
          ),
      ],
    ),
  );

  // One limit: its name and what happens past it, beside its number. Only a
  // number with a unit may have decimals.
  Widget _limit({
    required String name,
    required String effect,
    required TextEditingController controller,
    String? warning,
    String? unit,
  }) {
    final theme = Theme.of(context);
    return Row(
      // The box stays put when a warning appears while the user types.
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 20,
      children: [
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            spacing: 2,
            children: [
              Text(name, style: theme.textTheme.titleMedium),
              Text(effect, style: theme.textTheme.bodySmall),
              if (warning != null)
                Text(
                  warning,
                  style: theme.textTheme.bodySmall?.copyWith(
                    color: theme.colorScheme.error,
                  ),
                ),
            ],
          ),
        ),
        SizedBox(
          width: 104,
          child: Semantics(
            label: name,
            child: TextField(
              controller: controller,
              textAlign: TextAlign.end,
              keyboardType: TextInputType.numberWithOptions(
                decimal: unit != null,
              ),
              inputFormatters: [
                unit == null
                    ? FilteringTextInputFormatter.digitsOnly
                    : FilteringTextInputFormatter.allow(RegExp(r'[0-9.]')),
              ],
              onChanged: (_) => setState(() {}),
              decoration: InputDecoration(
                hintText: 'No limit',
                suffixText: controller.text.isEmpty || unit == null
                    ? null
                    : ' $unit',
              ),
            ),
          ),
        ),
      ],
    );
  }
}

// What one check of the limits saw and did, for a bug report.
class _Check {
  _Check(this.started);
  final DateTime started;
  var loaded = <(WorkspaceTab, PageSurface)>[];
  final shown = <WorkspaceTab>{};
  final memory = <PageSurface, PageMemory>{};
  final outcome = <WorkspaceTab, String>{};
  String? failure;
  int? counted;
  bool over = false;
}
