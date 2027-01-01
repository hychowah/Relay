import 'package:material_ui/material_ui.dart';

import 'relay_api.dart';
import 'workspace.dart';

const providerNames = {
  'deepseek': 'DeepSeek',
  'anthropic': 'Claude',
  'openai': 'OpenAI',
  'fixture': 'Demo',
};

Map<String, String> effortNames(Json provider) {
  const labels = {
    'default': 'Provider default',
    'none': 'None',
    'low': 'Low',
    'medium': 'Medium',
    'high': 'High',
    'xhigh': 'Extra high',
    'max': 'Maximum',
  };
  final choices =
      provider['effortChoices'] as List? ??
      const ['default', 'none', 'low', 'high', 'max'];
  return {
    for (final choice in choices)
      if (labels.containsKey(choice)) choice as String: labels[choice]!,
  };
}

/// The saved or default model of each provider that has a key, which the user
/// can switch to without the settings dialog.
Future<List<Json>> _modelChoices(RelayApi api) async {
  final settings = await Future.wait([
    for (final mode in providerNames.keys)
      if (mode != 'fixture') api.providerSettings(mode),
  ]);
  return [
    for (final choice in settings)
      if (choice['hasKey'] == true && choice['model'] is String) choice,
  ];
}

/// Makes [settings]' model the one that answers, in every chat.
Future<void> _useModel(Workspace w, Json settings) async {
  await w.api.saveProvider({
    for (final key in ['mode', 'model', 'reasoningEffort']) key: ?settings[key],
  });
  await w.loadConfig();
}

/// The button that names the chat's model, and its menu: the model, its
/// thinking effort and how long answers are. [onSettings] opens the dialog for
/// other models and keys.
class ModelMenu extends StatefulWidget {
  const ModelMenu(
    this.workspace,
    this.controller, {
    super.key,
    required this.onSettings,
  });
  final Workspace workspace;
  final MenuController controller;
  final VoidCallback onSettings;
  @override
  State<ModelMenu> createState() => _ModelMenuState();
}

class _ModelMenuState extends State<ModelMenu> {
  List<Json> _choices = [];
  bool _failed = false;
  Workspace get w => widget.workspace;

  Future<void> _load() async {
    try {
      final choices = await _modelChoices(w.api);
      if (mounted) {
        setState(() {
          _choices = choices;
          _failed = false;
        });
      }
    } catch (_) {
      if (mounted) setState(() => _failed = true);
    }
  }

  Future<void> _change(Future<void> Function() change) async {
    try {
      await change();
    } catch (e) {
      w.error = e.toString();
      w.changed();
    }
  }

  String get _label => [
    w.provider['model'] as String? ?? 'Choose model',
    if (w.provider['supportsReasoningEffort'] == true)
      switch (w.effort) {
        null || 'inherit' || 'default' => null,
        'none' => 'thinking off',
        final effort =>
          '${(effortNames(w.provider)[effort] ?? effort).toLowerCase()} effort',
      },
    if (w.responseStyle != 'standard') w.responseStyle,
  ].nonNulls.join(', ');

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final small = TextStyle(
      fontSize: 12,
      height: 18 / 12,
      color: colors.onSurfaceVariant,
    );
    return MenuAnchor(
      controller: widget.controller,
      animated: !MediaQuery.disableAnimationsOf(context),
      onOpen: _load,
      builder: (context, controller, _) => TextButton(
        onPressed: () =>
            controller.isOpen ? controller.close() : controller.open(),
        style: TextButton.styleFrom(
          foregroundColor: colors.onSurfaceVariant,
          padding: const EdgeInsets.all(6),
          visualDensity: VisualDensity.standard,
          minimumSize: Size(
            0,
            theme.platform == TargetPlatform.android ? 44 : 32,
          ),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          spacing: 4,
          children: [
            Flexible(
              child: Text(
                _label,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(fontSize: 12, letterSpacing: 0),
              ),
            ),
            const Icon(Icons.expand_more, size: 14),
          ],
        ),
      ),
      menuChildren: [
        for (final choice in _shown)
          MenuItemButton(
            closeOnActivate: false,
            trailingIcon: _current(choice)
                ? Icon(Icons.check, size: 16, color: colors.primary)
                : null,
            onPressed: w.busy || _current(choice)
                ? null
                : () => _change(() => _useModel(w, choice)),
            child: Semantics(
              selected: _current(choice),
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 5),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      choice['model'] as String,
                      style: _current(choice)
                          ? TextStyle(color: colors.onSurface)
                          : null,
                    ),
                    if (providerNames[choice['mode']] case final provider?)
                      Text(provider, style: small),
                  ],
                ),
              ),
            ),
          ),
        if (_failed)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
            child: Text('Could not load your other models.', style: small),
          ),
        MenuItemButton(
          onPressed: widget.onSettings,
          child: const Text('Other models and keys…'),
        ),
        const Divider(height: 12),
        if (w.provider['supportsReasoningEffort'] == true)
          _Choices(
            'Thinking effort',
            {'inherit': 'Connection default', ...effortNames(w.provider)},
            chosen: w.effort ?? 'inherit',
            onChosen: w.busy
                ? null
                : (effort) => _change(
                    () => w.changeEffort(effort == 'inherit' ? null : effort),
                  ),
          ),
        _Choices(
          'Answer length',
          const {
            'quick': 'Quick',
            'standard': 'Standard',
            'detailed': 'Detailed',
          },
          chosen: w.responseStyle,
          onChosen: (style) {
            w
              ..responseStyle = style
              ..changed();
          },
        ),
        if (w.busy)
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 0, 12, 8),
            child: Text(
              'Model and effort can change once Relay is done.',
              style: small,
            ),
          ),
      ],
    );
  }

  /// The models to choose from, the current one among them at once, before the
  /// others are known.
  List<Json> get _shown => [
    if (w.provider['model'] is String && !_choices.any(_current)) w.provider,
    ..._choices,
  ];

  bool _current(Json choice) =>
      choice['model'] == w.provider['model'] &&
      choice['mode'] == w.provider['mode'];
}

/// A few choices side by side under their name, one of them [chosen].
class _Choices extends StatelessWidget {
  const _Choices(
    this.name,
    this.names, {
    required this.chosen,
    required this.onChosen,
  });
  final String name;
  final Map<String, String> names;
  final String chosen;
  final ValueChanged<String>? onChosen;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    return Padding(
      padding: const EdgeInsets.fromLTRB(10, 4, 10, 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        spacing: 4,
        children: [
          Text(
            name,
            style: TextStyle(
              fontSize: 12,
              height: 18 / 12,
              color: colors.onSurfaceVariant,
            ),
          ),
          Container(
            width: 280,
            padding: const EdgeInsets.all(2),
            decoration: BoxDecoration(
              color: theme.hoverColor,
              borderRadius: BorderRadius.circular(8),
            ),
            child: Wrap(
              children: [
                for (final MapEntry(key: id, value: label) in names.entries)
                  Semantics(
                    selected: id == chosen,
                    child: TextButton(
                      onPressed: onChosen == null ? null : () => onChosen!(id),
                      style: TextButton.styleFrom(
                        foregroundColor: colors.onSurface,
                        backgroundColor: id == chosen
                            ? colors.surface
                            : Colors.transparent,
                        padding: const EdgeInsets.symmetric(horizontal: 10),
                        visualDensity: VisualDensity.standard,
                        minimumSize: Size(
                          0,
                          theme.platform == TargetPlatform.android ? 44 : 30,
                        ),
                        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(6),
                        ),
                      ),
                      child: Text(
                        label,
                        style: TextStyle(
                          fontSize: 12,
                          fontWeight: id == chosen
                              ? FontWeight.w600
                              : FontWeight.w400,
                        ),
                      ),
                    ),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class ProviderSettings extends StatefulWidget {
  const ProviderSettings({super.key, required this.workspace});
  final Workspace workspace;
  @override
  State<ProviderSettings> createState() => _ProviderSettingsState();
}

class _ProviderSettingsState extends State<ProviderSettings> {
  Json? settings;
  List<Json> models = [];
  bool loading = true, saving = false;
  String? error;
  int request = 0;
  RelayApi get api => widget.workspace.api;
  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load([String? mode]) async {
    final current = ++request;
    setState(() {
      loading = true;
      error = null;
      models = [];
    });
    try {
      final next = await api.providerSettings(mode);
      if (!mounted || current != request) return;
      setState(() => settings = next);
      if (next['hasKey'] == true || next['mode'] == 'fixture') {
        await loadModels();
      }
    } catch (e) {
      if (mounted && current == request) setState(() => error = e.toString());
    } finally {
      if (mounted && current == request) setState(() => loading = false);
    }
  }

  Future<void> loadModels() async {
    final current = ++request;
    setState(() {
      loading = true;
      error = null;
    });
    try {
      final result = await api.providerModels({'mode': settings!['mode']});
      if (!mounted || current != request) return;
      setState(() {
        models = result;
        // The server sends the saved or default model. Lists can include models
        // that cannot chat (OpenAI's do), so never fall back to the first entry.
        if (!models.any((m) => m['id'] == settings!['model'])) {
          settings!['model'] = null;
        }
      });
    } catch (e) {
      if (mounted && current == request) setState(() => error = e.toString());
    } finally {
      if (mounted && current == request) setState(() => loading = false);
    }
  }

  Json? get selectedModel =>
      models.where((m) => m['id'] == settings?['model']).firstOrNull;
  bool get effort => selectedModel?['supportsReasoningEffort'] == true;
  Future<void> save() async {
    setState(() {
      saving = true;
      error = null;
    });
    try {
      await _useModel(widget.workspace, {
        ...settings!,
        'reasoningEffort': effort
            ? settings!['reasoningEffort'] ?? 'default'
            : 'default',
      });
      if (mounted) Navigator.pop(context);
    } catch (e) {
      if (mounted) setState(() => error = e.toString());
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: const Text('Provider and model'),
    content: SizedBox(
      width: 440,
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          spacing: 16,
          children: [
            if (loading || saving) const LinearProgressIndicator(),
            if (settings != null) ...[
              DropdownButtonFormField<String>(
                initialValue: settings!['mode'] as String,
                decoration: const InputDecoration(labelText: 'Provider'),
                items: providerNames.entries
                    .map(
                      (e) =>
                          DropdownMenuItem(value: e.key, child: Text(e.value)),
                    )
                    .toList(),
                onChanged: saving || loading ? null : (value) => load(value),
              ),
              if (settings!['mode'] != 'fixture' &&
                  settings!['keyStatus'] is String)
                Align(
                  alignment: Alignment.centerLeft,
                  child: Text(settings!['keyStatus'] as String),
                ),
              Align(
                alignment: Alignment.centerLeft,
                child: TextButton(
                  onPressed: loading || saving ? null : loadModels,
                  child: const Text('Load available models'),
                ),
              ),
              if (models.isNotEmpty)
                DropdownButtonFormField<String>(
                  key: ValueKey('${settings!['mode']}:${settings!['model']}'),
                  initialValue: settings!['model'] as String?,
                  hint: const Text('Choose a model'),
                  isExpanded: true,
                  decoration: const InputDecoration(labelText: 'Model'),
                  items: models
                      .map(
                        (m) => DropdownMenuItem(
                          value: m['id'] as String,
                          child: Text(
                            m['name'] as String,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                      )
                      .toList(),
                  onChanged: saving
                      ? null
                      : (value) => setState(() {
                          settings!['model'] = value;
                          settings!['reasoningEffort'] = 'default';
                        }),
                ),
              if (effort)
                DropdownButtonFormField<String>(
                  initialValue:
                      settings!['reasoningEffort'] as String? ?? 'default',
                  decoration: const InputDecoration(
                    labelText: 'Default thinking effort',
                  ),
                  items: effortNames(selectedModel!).entries
                      .map(
                        (e) => DropdownMenuItem(
                          value: e.key,
                          child: Text(e.value),
                        ),
                      )
                      .toList(),
                  onChanged: saving
                      ? null
                      : (value) => setState(
                          () => settings!['reasoningEffort'] = value,
                        ),
                ),
            ],
            if (error != null)
              Text(
                error!,
                style: TextStyle(color: Theme.of(context).colorScheme.error),
              ),
          ],
        ),
      ),
    ),
    actions: [
      TextButton(
        onPressed: saving ? null : () => Navigator.pop(context),
        child: const Text('Close'),
      ),
      FilledButton(
        onPressed:
            loading ||
                saving ||
                models.isEmpty ||
                settings?['model'] == null ||
                widget.workspace.busy
            ? null
            : save,
        child: const Text('Save'),
      ),
    ],
  );
}
