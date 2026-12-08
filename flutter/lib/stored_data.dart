import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'relay_api.dart';
import 'workspace_dialogs.dart';
import 'workspace_style.dart';

/// A size as people read it: 0 B, 812 B, 3.4 KB, 12 MB.
String dataSize(int bytes) {
  if (bytes < 1000) return '$bytes B';
  var size = bytes / 1000;
  for (final unit in ['KB', 'MB']) {
    if (size < 1000) {
      return '${size < 10 ? size.toStringAsFixed(1) : size.round()} $unit';
    }
    size /= 1000;
  }
  return '${size < 10 ? size.toStringAsFixed(1) : size.round()} GB';
}

/// What the Relay server keeps as the user works, such as conversations,
/// browsing history and highlights: each kind with its size, a clear button
/// and optional auto-clean limits. The server owns the list, so a new kind of
/// data appears here without a client change.
class StoredDataDialog extends StatefulWidget {
  const StoredDataDialog({super.key, required this.api});
  final RelayApi api;
  @override
  State<StoredDataDialog> createState() => _StoredDataDialogState();
}

class _StoredDataDialogState extends State<StoredDataDialog> {
  List<Json>? kinds;
  String? error;
  int loads = 0;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final loaded = await widget.api.storedData();
      if (mounted) {
        setState(() {
          kinds = loaded;
          loads++;
        });
      }
    } catch (e) {
      if (mounted) setState(() => error = e.toString());
    }
  }

  /// Makes a change on the server, then shows what it left. Answers how many
  /// items the change would delete when the server wants that agreed first:
  /// nothing was changed then, and the row keeps what the user typed.
  Future<int> _change(Future<int> Function() change) async {
    try {
      final older = await change();
      if (mounted) setState(() => error = null);
      if (older > 0) return older;
    } catch (e) {
      if (mounted) setState(() => error = e.toString());
    }
    await _load();
    return 0;
  }

  @override
  Widget build(BuildContext context) => WorkspaceDialog(
    title: 'Stored data',
    child: Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 14,
      children: [
        const Text('Kept on the Relay server, for every device that uses it.'),
        if (kinds == null && error == null) const LinearProgressIndicator(),
        if (error != null)
          Text(
            error!,
            style: TextStyle(color: Theme.of(context).colorScheme.error),
          ),
        for (final kind in kinds ?? const <Json>[])
          _StoredKind(
            // Each load starts the rows afresh with the saved limits, also
            // after the server refused a change.
            key: ValueKey('${kind['id']} $loads'),
            kind: kind,
            onClear: () => _change(() async {
              await widget.api.clearStoredData(kind['id'] as String);
              return 0;
            }),
            onAutoClean: (limit, value, {deleteOlder = false}) => _change(
              () => widget.api.setAutoClean(
                kind['id'] as String,
                limit,
                value,
                deleteOlder: deleteOlder,
              ),
            ),
          ),
      ],
    ),
  );
}

/// One kind of stored data: its size, a clear button, and a line for each
/// auto-clean limit it offers. Every kind has an age limit; a kind with
/// `autoCleanKeep` also has a count limit.
class _StoredKind extends StatelessWidget {
  const _StoredKind({
    super.key,
    required this.kind,
    required this.onClear,
    required this.onAutoClean,
  });
  final Json kind;
  final VoidCallback onClear;

  /// Saves one limit, `autoCleanDays` or `autoCleanKeep`; answers how many
  /// items it would delete now when that needs [deleteOlder] first.
  final Future<int> Function(String limit, int? value, {bool deleteOlder})
  onAutoClean;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final name = kind['name'] as String, items = kind['items'] as int;
    return Container(
      padding: const EdgeInsets.fromLTRB(14, 10, 8, 6),
      decoration: BoxDecoration(
        border: Border.all(color: colors.outlineVariant),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  name,
                  style: const TextStyle(fontWeight: FontWeight.w600),
                ),
              ),
              Text(
                '${items == 1 ? '1 item' : '$items items'} · '
                '${dataSize(kind['bytes'] as int)}',
                style: TextStyle(fontSize: 13, color: colors.onSurfaceVariant),
              ),
              const SizedBox(width: 6),
              ConfirmDeleteButton(
                tooltip: 'Clear ${name.toLowerCase()}',
                label: 'Clear',
                onConfirmed: items == 0 ? null : onClear,
              ),
            ],
          ),
          Text(
            kind['description'] as String,
            style: TextStyle(fontSize: 13, color: colors.onSurfaceVariant),
          ),
          _AutoCleanLimit(
            saved: kind['autoCleanDays'] as int?,
            start: 30,
            off: 'Auto-clean by age is off',
            before: 'Auto-clean items older than',
            after: 'days',
            onSave: (value, {deleteOlder = false}) =>
                onAutoClean('autoCleanDays', value, deleteOlder: deleteOlder),
          ),
          if (kind.containsKey('autoCleanKeep'))
            _AutoCleanLimit(
              saved: kind['autoCleanKeep'] as int?,
              start: 100,
              off: 'Auto-clean by count is off',
              before: 'Keep only the newest',
              after: 'items',
              onSave: (value, {deleteOlder = false}) =>
                  onAutoClean('autoCleanKeep', value, deleteOlder: deleteOlder),
            ),
        ],
      ),
    );
  }
}

/// One auto-clean limit's line: a switch, and when on, a number to save.
/// Turning it off deletes nothing, so it is saved at once; a number that
/// would delete items now shows how many and waits for a second click.
class _AutoCleanLimit extends StatefulWidget {
  const _AutoCleanLimit({
    required this.saved,
    required this.start,
    required this.off,
    required this.before,
    required this.after,
    required this.onSave,
  });

  /// The saved number, or null when the limit is off.
  final int? saved;

  /// The number offered when the user turns the limit on.
  final int start;
  final String off, before, after;

  /// Saves the number, or null for off; answers how many items it would
  /// delete now when that needs [deleteOlder] first.
  final Future<int> Function(int? value, {bool deleteOlder}) onSave;
  @override
  State<_AutoCleanLimit> createState() => _AutoCleanLimitState();
}

class _AutoCleanLimitState extends State<_AutoCleanLimit> {
  late bool on = widget.saved != null;
  // Nothing is sent while the user types: a number takes effect with Save.
  late final number = TextEditingController(
    text: '${widget.saved ?? widget.start}',
  );
  // The items a typed number would delete now, shown until the user agrees
  // or changes the number. A click just after it shows is ignored, so a
  // double-click on Save does not delete.
  int? older;
  Timer? settling;

  @override
  void dispose() {
    settling?.cancel();
    number.dispose();
    super.dispose();
  }

  int? get _typed {
    final typed = int.tryParse(number.text);
    return typed != null && typed >= 1 ? typed : null;
  }

  Future<void> _save({bool deleteOlder = false}) async {
    final typed = _typed;
    if (typed == null) return;
    final wouldDelete = await widget.onSave(typed, deleteOlder: deleteOlder);
    if (!mounted || wouldDelete == 0) return;
    settling?.cancel();
    settling = Timer(const Duration(milliseconds: 400), () {});
    setState(() => older = wouldDelete);
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final agree = older;
    // Wraps on a narrow screen.
    return Wrap(
      crossAxisAlignment: WrapCrossAlignment.center,
      spacing: 8,
      children: [
        Switch(
          value: on,
          onChanged: (value) {
            setState(() {
              on = value;
              older = null;
            });
            if (!value && widget.saved != null) widget.onSave(null);
          },
        ),
        if (!on)
          Text(widget.off)
        else ...[
          Text(widget.before),
          SizedBox(
            width: 58,
            child: TextField(
              controller: number,
              textAlign: TextAlign.center,
              keyboardType: TextInputType.number,
              inputFormatters: [
                FilteringTextInputFormatter.digitsOnly,
                LengthLimitingTextInputFormatter(4),
              ],
              decoration: const InputDecoration(isDense: true),
              onChanged: (_) => setState(() => older = null),
              onSubmitted: (_) => _save(),
            ),
          ),
          Text(widget.after),
          if (agree != null)
            TapRegion(
              onTapOutside: (_) => setState(() => older = null),
              child: FilledButton.icon(
                style: FilledButton.styleFrom(
                  backgroundColor: colors.error,
                  foregroundColor: colors.onError,
                ),
                onPressed: () {
                  if (settling?.isActive ?? false) return;
                  _save(deleteOlder: true);
                },
                icon: const Icon(Icons.delete_outline, size: 18),
                label: Text(
                  'Delete $agree older ${agree == 1 ? 'item' : 'items'}',
                ),
              ),
            )
          else if (_typed != widget.saved)
            FilledButton.tonal(
              onPressed: _typed == null ? null : _save,
              child: const Text('Save'),
            ),
        ],
      ],
    );
  }
}
