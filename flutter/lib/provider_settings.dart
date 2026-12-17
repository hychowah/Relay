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
      await api.saveProvider({
        'mode': settings!['mode'],
        'model': settings!['model'],
        'reasoningEffort': effort
            ? settings!['reasoningEffort'] ?? 'default'
            : 'default',
      });
      await widget.workspace.loadConfig();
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
