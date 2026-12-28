// Desktop only. The form for one question of a test case, and what the user has
// typed in it, which stays while the test case itself is read again.
import 'dart:convert';

import 'package:material_ui/material_ui.dart';
import 'package:uuid/uuid.dart';

import 'case_story.dart';
import 'relay_api.dart';
import 'test_case_parts.dart';

const checkRoles = {
  'flagged': 'The same question',
  'next use': 'Asked in a new chat',
  'control': 'Must stay right',
};

/// What kind of question it is.
String roleName(Object? role) => checkRoles[role] ?? 'Another kind of question';

typedef _Wrong = ({Json? fact, String was, TextEditingController text});

/// What the user makes of one question. It was begun on one [version] of the
/// test case's checks, and can only be saved to that one.
class CheckDraft {
  CheckDraft(SeenCase seen, this.check)
    : version = seen.data['version'] as String,
      _source = seen.source,
      role =
          check?['role'] ??
          (seen.checks.any((check) => check['role'] == 'flagged')
              ? 'control'
              : 'flagged') {
    final asked =
        check?['question'] ??
        // A new one is about the question itself, unless there is one already.
        (role == 'flagged' && seen.data['question'] != null
            ? {'messageId': seen.data['question']['id']}
            : null);
    if (asked != null) {
      final shown = seen.question({'question': asked});
      _askedText = shown['text'] ?? '';
      question.text = _askedText;
      askedIn = shown['projectId'];
      if (shown['unavailable'] == null) {
        _asked = asked;
        _shown.add(asked);
      }
    } else {
      askedIn = seen.inputs?['project']?['id'];
    }
    final expects = check?['expects'] as Json?;
    nothing = check != null && expects == null;
    belongsTo = askedIn;
    if (expects != null && seen.fact(expects)['unavailable'] == null) {
      final value = seen.fact(expects);
      _expects = expects;
      _shown.add(expects);
      right.text = value['content'];
      about.text = value['key'];
      onlyFor.text = value['appliesTo'] ?? '';
      belongsTo = value['projectId'];
    }
    _expected = _rightAnswer;
    for (final Json fact in check?['forbids'] ?? const []) {
      final value = seen.fact(fact), was = value['content'] as String? ?? '';
      wrong.add((fact: fact, was: was, text: TextEditingController(text: was)));
      if (value['unavailable'] == null) {
        _places[wrong.length - 1] = value;
        _shown.add(fact);
      }
    }
    from.text = check?['from'] ?? '';
    _start = _typed;
  }

  /// The check as it was, or null for a new one.
  final Json? check;
  final String version;
  final String? _source;
  String role;
  final question = TextEditingController(), right = TextEditingController();
  final about = TextEditingController(), onlyFor = TextEditingController();
  final from = TextEditingController();
  final wrong = <_Wrong>[];
  final _places = <int, Json>{};

  /// The question and the answers that it began with, as the check names them.
  final _shown = <Json>[];

  /// The projects that it is asked in and that the right answer is for. Null:
  /// none, and for everything.
  String? askedIn, belongsTo;

  /// Whether nothing should be saved from the message.
  bool nothing = false;

  /// The test case was changed elsewhere since, so this can no longer be saved.
  bool stale = false;

  /// Why it is not saved.
  String? error;

  /// What was sent when Relay did not answer, so that nobody knows yet whether
  /// it was saved.
  Json? sent;

  Json? _asked, _expects;
  String _askedText = '';
  late final String _start, _expected;
  late final String _id = check?['id'] ?? const Uuid().v4();

  String get _rightAnswer =>
      jsonEncode([right.text, about.text, onlyFor.text, belongsTo]);
  String get _typed => jsonEncode([
    ...[role, question.text, askedIn, _rightAnswer, nothing, from.text],
    for (final item in wrong) item.text.text,
  ]);
  bool get changed => _typed != _start;

  /// The question of the message is asked where that message is.
  bool get asksMessage =>
      _asked?['messageId'] != null && question.text.trim() == _askedText.trim();

  /// Whether the form shows something that [seen] can no longer show, or does
  /// not tell of. A text that a person wrote stands only in the checks, so once
  /// it is out of them nobody can tell whether it was forgotten since.
  bool isGoneIn(SeenCase seen) {
    final written = {
      for (final check in seen.checks)
        for (final part in [
          check['question'],
          check['expects'],
          ...check['forbids'] as List,
        ])
          jsonEncode(part),
    };
    return _shown.any(
      (part) => part.containsKey('messageId')
          ? seen.message(part['messageId'])['unavailable'] != null
          : part.containsKey('versionId')
          ? seen.fact(part)['unavailable'] != null
          : !written.contains(jsonEncode(part)),
    );
  }

  /// The check to save, or null with an [error] when something is missing. What
  /// was not changed stays tied to memory's own value.
  Json? build() {
    String of(TextEditingController field) => field.text.trim();
    final sameRight = _expects != null && _rightAnswer == _expected;
    final added = [
      for (final (index, item) in wrong.indexed)
        if (item.fact == null || of(item.text) != item.was.trim())
          if (of(item.text).isNotEmpty) index,
    ];
    error = of(question).isEmpty
        ? 'Write the question.'
        : !nothing && of(right).isEmpty
        ? 'Write the right answer, or tick “Nothing should be saved”.'
        : of(about).isEmpty && (!nothing || added.isNotEmpty)
        ? 'Write what it is about, such as “housing diameter”.'
        : of(from).isNotEmpty && !_isDay(of(from))
        ? 'Write the day like 2026-12-27.'
        : null;
    if (error != null) return null;
    Json value(String content, [Json? place]) => {
      'projectId': place == null ? belongsTo : place['projectId'],
      'key': place?['key'] ?? of(about),
      'content': content,
      'appliesTo': place?['appliesTo'] ?? of(onlyFor),
    };
    return {
      'id': _id,
      'role': role,
      'question': asksMessage
          ? _asked
          : {'text': of(question), 'projectId': askedIn},
      'expects': nothing
          ? null
          : sameRight
          ? _expects
          : value(of(right)),
      'forbids': [
        for (final (index, item) in wrong.indexed)
          if (added.contains(index))
            value(of(item.text), _places[index])
          else if (item.fact != null &&
              (of(item.text).isNotEmpty || item.was.isEmpty))
            item.fact,
      ],
      'source': check == null
          ? role == 'control'
                ? null
                : _source
          : check!['source'],
      if (of(from).isNotEmpty) 'from': of(from),
      'verified': true,
    };
  }

  static bool _isDay(String text) =>
      RegExp(r'^\d{4}-\d\d-\d\d$').hasMatch(text) &&
      DateTime.tryParse(text)?.toIso8601String().substring(0, 10) == text;

  void dispose() {
    for (final field in [question, right, about, onlyFor, from]) {
      field.dispose();
    }
    for (final item in wrong) {
      item.text.dispose();
    }
  }
}

class CheckForm extends StatefulWidget {
  const CheckForm({
    super.key,
    required this.draft,
    required this.projects,
    required this.busy,
    required this.onClose,
    required this.onSave,
  });
  final CheckDraft draft;
  final Map<String, String> projects;
  final bool busy;
  final VoidCallback onClose, onSave;
  @override
  State<CheckForm> createState() => _CheckFormState();
}

class _CheckFormState extends State<CheckForm> {
  CheckDraft get draft => widget.draft;

  /// Nothing can be typed that would not be in what is saved.
  bool get locked => draft.stale || draft.sent != null || widget.busy;

  Widget labeled(String label, Widget field) => Padding(
    padding: const EdgeInsets.only(bottom: 12),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 4,
      children: [
        ExcludeSemantics(
          child: Text(label, style: Theme.of(context).textTheme.bodySmall),
        ),
        Semantics(label: label, child: field),
      ],
    ),
  );

  Widget text(
    String label,
    TextEditingController field, {
    bool first = false,
    bool on = true,
    String? hint,
    Widget? remove,
  }) => labeled(
    label,
    TextField(
      controller: field,
      autofocus: first,
      enabled: on,
      readOnly: locked,
      minLines: 1,
      maxLines: 6,
      decoration: InputDecoration(hintText: hint, suffixIcon: remove),
      onChanged: (_) => setState(() {}),
    ),
  );

  Widget project(
    String label,
    String none,
    String? value,
    void Function(String?) choose, {
    bool on = true,
  }) => labeled(
    label,
    DropdownButtonFormField<String?>(
      initialValue: value,
      isExpanded: true,
      items: [
        DropdownMenuItem(value: null, child: Text(none)),
        for (final MapEntry(:key, value: name) in {
          ?value: 'another project',
          ...widget.projects,
        }.entries)
          DropdownMenuItem(
            value: key,
            child: Text(name, overflow: TextOverflow.ellipsis),
          ),
      ],
      onChanged: on && !locked
          ? (value) => setState(() => choose(value))
          : null,
    ),
  );

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ScreenHead(
          draft.check == null ? 'Add a question' : 'Edit this question',
          focused: false,
        ),
        if (draft.stale)
          const Padding(
            padding: EdgeInsets.fromLTRB(22, 0, 22, 12),
            child: Notice(
              Icons.warning_amber_rounded,
              'This test was changed elsewhere, so your edit is not saved.',
              'Your text is still here. Copy what you need, close this and edit the test as it is now.',
            ),
          ),
        Expanded(
          child: SingleChildScrollView(
            // So that Page Down works wherever the keyboard is.
            primary: true,
            padding: const EdgeInsets.fromLTRB(22, 0, 22, 8),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                labeled(
                  'Kind',
                  DropdownButtonFormField<String>(
                    initialValue: draft.role,
                    items: [
                      for (final MapEntry(:key, :value) in {
                        draft.role: roleName(draft.role),
                        ...checkRoles,
                      }.entries)
                        DropdownMenuItem(value: key, child: Text(value)),
                    ],
                    onChanged: locked
                        ? null
                        : (role) => setState(() => draft.role = role!),
                  ),
                ),
                text('Question', draft.question, first: true),
                project(
                  draft.asksMessage
                      ? 'Asked in (where you asked it)'
                      : 'Asked in',
                  'No project',
                  draft.askedIn,
                  (id) => draft.askedIn = id,
                  on: !draft.asksMessage,
                ),
                CheckboxListTile(
                  controlAffinity: ListTileControlAffinity.leading,
                  contentPadding: EdgeInsets.zero,
                  title: const Text(
                    'Nothing should be saved from this message',
                  ),
                  value: draft.nothing,
                  onChanged: locked
                      ? null
                      : (on) => setState(() => draft.nothing = on!),
                ),
                const SizedBox(height: 8),
                text('Right answer', draft.right, on: !draft.nothing),
                text(
                  'What it is about',
                  draft.about,
                  hint: 'Such as: housing diameter',
                ),
                text(
                  'Only for (empty: always)',
                  draft.onlyFor,
                  on: !draft.nothing,
                ),
                project(
                  'The right answer is for the project',
                  'All projects',
                  draft.belongsTo,
                  (id) => draft.belongsTo = id,
                  on: !draft.nothing,
                ),
                for (final (index, item) in draft.wrong.indexed)
                  text(
                    item.fact != null && item.was.isEmpty
                        ? 'Wrong answer ${index + 1} (it can no longer be shown)'
                        : 'Wrong answer ${index + 1} (empty: none)',
                    item.text,
                  ),
                Align(
                  alignment: Alignment.centerLeft,
                  child: TextButton.icon(
                    onPressed: locked
                        ? null
                        : () => setState(
                            () => draft.wrong.add((
                              fact: null,
                              was: '',
                              text: TextEditingController(),
                            )),
                          ),
                    icon: const Icon(Icons.add, size: 16),
                    label: const Text('Add a wrong answer'),
                  ),
                ),
                const SizedBox(height: 8),
                text(
                  'Counts from the day (empty: always)',
                  draft.from,
                  hint: '2026-12-27',
                ),
              ],
            ),
          ),
        ),
        const Divider(),
        Padding(
          padding: const EdgeInsets.fromLTRB(22, 10, 22, 12),
          child: Row(
            spacing: 8,
            children: [
              Expanded(
                child: Semantics(
                  liveRegion: true,
                  child: Text(
                    draft.error ?? '',
                    style: TextStyle(
                      color: Theme.of(context).colorScheme.error,
                    ),
                  ),
                ),
              ),
              TextButton(onPressed: widget.onClose, child: const Text('Close')),
              FilledButton(
                onPressed: locked ? null : widget.onSave,
                child: const Text('Save'),
              ),
            ],
          ),
        ),
      ],
    );
  }
}
