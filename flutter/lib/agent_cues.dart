import 'dart:async';

import 'page_surface.dart';
import 'relay_records.dart';
import 'workspace.dart';

/// Shows on a Browser tab's page what the agent does there and between its
/// steps, while a reply runs in the conversation on screen. It only follows
/// the run's own tool records. The page suppresses cues during a screen
/// capture and the next renewal shows the current activity again.
class AgentCues {
  AgentCues(this._workspace) {
    _workspace.addListener(_follow);
  }

  final Workspace _workspace;
  Timer? _renewal;
  // The page showing the cue, what it shows, and the last step shown.
  BrowserSurface? _page;
  AgentActivity? _now;
  String? _stepId;

  void _follow({bool renew = false}) {
    final run = _workspace.running;
    final tools = [
      for (final tool in _workspace.snapshot?.tools ?? const <ToolRecord>[])
        if (tool.runId == run?.id) tool,
    ];
    final last = tools.where((tool) => _tabOf(tool) != null).lastOrNull;
    final tabId = last == null ? null : _tabOf(last);
    final page = _workspace.tabs
        .where((tab) => tab.id == tabId)
        .firstOrNull
        ?.page
        ?.browser;
    if (page != _page) {
      unawaited(_page?.showAgent(null));
      _page = page;
      _now = null;
    }
    if (page == null || last == null) {
      _renewal?.cancel();
      _renewal = null;
      return;
    }
    _renewal ??= Timer.periodic(cueLasts ~/ 3, (_) => _follow(renew: true));
    // Leave a newly completed step for the next renewal after the snapshot.
    if (page.capturing) return;
    final running = tools.where((tool) => tool.status == 'running').lastOrNull;
    final now = running == null ? AgentActivity.think : _activity(running);
    // A step shows once it is done: a refused one never happened, and a form
    // has fields to point at only after its read.
    final done = last.status == 'completed' && last.id != _stepId;
    if (!renew && !done && now == _now) return;
    if (done) _stepId = last.id;
    _now = now;
    unawaited(
      page.showAgent((
        now: now,
        step: done && !_failed(last)
            ? (action: _activity(last), targets: _targets(last))
            : null,
      )),
    );
  }

  // The agent writes a tool's input, so any other shape than the ones read
  // below names no tab or target.
  static String? _tabOf(ToolRecord tool) => switch (tool) {
    ToolRecord(
      name: 'app_call',
      input: {
        'appId': WorkspaceApp.browserId,
        'arguments': {'tabId': final String tabId},
      },
    ) =>
      tabId,
    ToolRecord(
      name: 'app_present',
      input: {'appId': WorkspaceApp.browserId},
      output: {'context': {'state': {'tabId': final String tabId}}},
    ) =>
      tabId,
    _ => null,
  };

  static AgentActivity _activity(ToolRecord tool) => switch (tool) {
    ToolRecord(
      name: 'app_call',
      input: {
        'appId': WorkspaceApp.browserId,
        'operation': final String operation,
      },
    ) =>
      switch (operation) {
        'browser.read' => AgentActivity.read,
        'browser.transcript' => AgentActivity.transcript,
        'browser.form' => AgentActivity.form,
        'browser.fill' => AgentActivity.fill,
        'browser.copyImage' => AgentActivity.copyImage,
        'browser.search' || 'browser.readUrl' => AgentActivity.search,
        _ => AgentActivity.work,
      },
    ToolRecord(name: 'app_present', input: {'appId': WorkspaceApp.browserId}) =>
      AgentActivity.open,
    _ => AgentActivity.work,
  };

  static List<String> _targets(ToolRecord tool) => switch (tool.input) {
    {'arguments': {'imageId': final String id}} => [id],
    {'arguments': {'fields': final List<Object?> fields}} => [
      for (final field in fields)
        if (field case {'id': final String id}) id,
    ],
    _ => const [],
  };

  static bool _failed(ToolRecord tool) => switch (tool.output) {
    {'error': String()} => true,
    _ => false,
  };

  void dispose() {
    _workspace.removeListener(_follow);
    _renewal?.cancel();
  }
}
