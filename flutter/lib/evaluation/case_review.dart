// Desktop only. The review of one test case: what happened, what would have
// been right, and what the user decides about it.
import 'dart:async';
import 'dart:convert';

import 'package:material_ui/material_ui.dart';

import '../relay_api.dart';
import '../workspace_style.dart';
import 'case_check_card.dart';
import 'case_decisions.dart';
import 'case_form.dart';
import 'case_message.dart';
import 'case_reports.dart';
import 'case_story.dart';
import 'case_words.dart';
import 'just_came.dart';
import 'kept_fresh.dart';
import 'seen_case.dart';
import 'test_case_parts.dart';

class CaseReview extends StatefulWidget {
  const CaseReview({
    super.key,
    required this.api,
    required this.id,
    required this.onBack,
    required this.onOpen,
    required this.onDone,
    required this.onChat,
    this.done,
  });
  final RelayApi api;
  final String id;

  /// What was done to the test case before this one.
  final String? done;
  final VoidCallback onBack;

  /// Opens another test case.
  final void Function(String id) onOpen;

  /// Goes on after a decision or a deletion, with what was done.
  /// To the next new one, if this one waited for a decision too.
  final void Function(String said, {required bool next}) onDone;
  final Future<void> Function(String chatId) onChat;
  @override
  State<CaseReview> createState() => _CaseReviewState();
}

class _CaseReviewState extends State<CaseReview> with KeptFresh {
  SeenCase? seen;
  Map<String, String>? projects;

  /// The test case itself is gone.
  bool gone = false;

  /// What the user edits, also while the test case is in Trash.
  CheckDraft? draft;

  /// What to do once the user gives up what they typed.
  VoidCallback? leaving;
  final _keep = FocusNode();
  bool choosing = false;

  late String? done = widget.done;
  (String, String)? notice;

  /// Whether Relay refused the last click. Null when it did not answer, so that
  /// a change since can be the click itself.
  bool? missed = false;

  /// So that the second press of two does not decide about the test that opens
  /// after the first.
  final _justCame = JustCame();

  /// The chat is being opened.
  bool toChat = false;

  /// All that others can change, as it was last seen.
  String? _was;

  @override
  void dispose() {
    draft?.dispose();
    _keep.dispose();
    _justCame.dispose();
    super.dispose();
  }

  @override
  Future<VoidCallback> load() async {
    final names = projects ??= {
      for (final project in await widget.api.projects(private: true))
        project.id: project.name,
    };
    try {
      final data = await widget.api.testCase(widget.id);
      return () => take(SeenCase(data, names));
    } on RelayApiException catch (e) {
      if (e.status != 404) rethrow;
      return () {
        if (gone) return;
        gone = true;
        notice = draft?.changed ?? false
            ? ('Your text was not saved.', 'It is gone with the test.')
            : null;
        seen = null;
        close();
      };
    }
  }

  void close() {
    draft?.dispose();
    draft = leaving = null;
    choosing = false;
  }

  /// Shows [next]. What is not the user's [own] change is told, and an edit
  /// that was begun before it stays, but can no longer be saved.
  void take(SeenCase next, {bool own = false}) {
    seen = next;
    _justCame.shows((next.data['unavailable'], next.data['expected'] != null));
    if (next.data['unavailable'] != null) {
      // It can come back, so what the user typed waits.
      choosing = false;
      notice = null;
      return;
    }
    final now = _changeable(next.data);
    final changed = !own && _was != null && _was != now;
    _was = next.data['status'] == 'preparing' ? null : now;
    if (own) notice = null;
    if (changed && missed != null) {
      notice = (
        missed!
            ? 'This test was changed elsewhere, so your last click did not count.'
            : 'This test was changed elsewhere.',
        'This is how it is now.',
      );
    }
    missed = false;
    final draft = this.draft;
    if (draft == null) return;
    final sent = draft.sent;
    if (sent != null) {
      draft.sent = null;
      if (next.checks.any((check) => jsonEncode(check) == jsonEncode(sent))) {
        close();
        notice = null;
        return;
      }
      draft.error = 'It was not saved. Try again.';
    }
    if (next.data['version'] == draft.version) return;
    if (draft.isGoneIn(next)) {
      final lost = draft.changed ? ' What you typed is not saved.' : '';
      close();
      notice = (
        'The form is closed.',
        'Something in this question was changed, or can no longer be shown.$lost',
      );
    } else {
      draft
        ..stale = true
        ..error = null;
    }
  }

  void refused(Object error) {
    missed = isRefusal(error) ? true : null;
    notice = isRefusal(error)
        ? ('Not done.', '$error')
        : (
            'Relay did not answer.',
            'Look below whether your last click counted.',
          );
  }

  Future<void> change(String what, Json body, [void Function()? then]) => send(
    () => widget.api.changeTestCase(widget.id, what, {
      'version': seen!.data['version'],
      ...body,
    }),
    (data) {
      done = null;
      take(SeenCase(data, projects!), own: true);
      then?.call();
    },
    refused: refused,
  );

  void put(List<Json> checks) =>
      unawaited(change('checks', {'checks': checks}));

  void save() {
    final draft = this.draft!, check = draft.build();
    if (check == null) return setState(() {});
    final checks = seen!.checks;
    final isNew = draft.check == null;
    unawaited(
      send(
        () => widget.api.changeTestCase(widget.id, 'checks', {
          'version': draft.version,
          'checks': [
            for (final item in checks) item['id'] == check['id'] ? check : item,
            if (isNew) check,
          ],
        }),
        (data) {
          close();
          done = null;
          take(SeenCase(data, projects!), own: true);
        },
        refused: (error) {
          if (isRefusal(error)) {
            draft.error = '$error';
          } else {
            draft
              ..sent = check
              ..error = 'Relay did not answer, so it is not known yet whether this was saved. Your text stays here as it is until Relay answers.';
          }
        },
      ),
    );
  }

  /// Whether it waits for a decision.
  bool get waits =>
      const {'candidate', 'deferred'}.contains(seen!.data['status']);

  /// The version that Relay checks does not tell of a decision made elsewhere,
  /// so the test case is read once more before this one is sent.
  void decide(String decision, String said) {
    if (!_justCame.counts) return;
    final waited = waits, was = _was;
    unawaited(
      send(
        () async {
          final now = await widget.api.testCase(widget.id);
          if (_changeable(now) != was) return (now, false);
          return (
            await widget.api.changeTestCase(widget.id, 'review', {
              'version': now['version'],
              'decision': decision,
            }),
            true,
          );
        },
        (answer) {
          final (data, decided) = answer;
          done = null;
          if (!decided) missed = true;
          take(SeenCase(data, projects!), own: decided);
          if (!decided) return;
          // One that was opened to change what was decided stays open.
          waited ? widget.onDone(said, next: true) : done = said;
        },
        refused: refused,
      ),
    );
  }

  /// Opens the chat, and then closes the window, unless that was closed or
  /// this test was left meanwhile.
  Future<void> openChat(String id) async {
    // The button is off only from the next frame on.
    if (toChat) return;
    final window = ModalRoute.of(context)!, navigator = window.navigator!;
    setState(() => toChat = true);
    try {
      await widget.onChat(id);
    } finally {
      if (mounted) setState(() => toChat = false);
    }
    if (mounted && window.isActive) leave(navigator.pop);
  }

  static String _changeable(Json data) => jsonEncode([
    for (final part in ['status', 'expected', 'membership', 'reports'])
      data[part],
  ]);

  /// Goes on with [then], after asking when something typed would be lost.
  void leave(VoidCallback then) {
    if (draft?.changed ?? false) {
      setState(() => leaving = then);
      WidgetsBinding.instance.addPostFrameCallback((_) => _keep.requestFocus());
    } else {
      setState(close);
      then();
    }
  }

  @override
  Widget build(BuildContext context) {
    final seen = this.seen, draft = this.draft;
    final open = seen != null && seen.data['unavailable'] == null;
    final inForm = open && draft != null;
    return PopScope(
      canPop: draft == null && !choosing,
      onPopInvokedWithResult: (popped, _) {
        if (popped) return;
        if (choosing) return setState(() => choosing = false);
        leave(() {
          if (!inForm) Navigator.pop(context);
        });
      },
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Expanded(
            child: inForm
                ? CheckForm(
                    key: ObjectKey(draft),
                    draft: draft,
                    projects: seen.projects,
                    busy: busy,
                    onClose: () => leave(() {}),
                    onSave: save,
                  )
                : open && choosing
                ? ChooseMessage(
                    api: widget.api,
                    seen: seen,
                    busy: busy,
                    notice: notice,
                    onClose: () => setState(() => choosing = false),
                    onChosen: (id) => unawaited(
                      change('source', {
                        'messageId': id,
                      }, () => choosing = false),
                    ),
                  )
                : _case(context, seen),
          ),
          if (leaving != null || !open && (draft?.changed ?? false))
            _leaving(context, hidden: !open),
        ],
      ),
    );
  }

  /// What the user typed and did not save, with the choice to give it up.
  Widget _leaving(BuildContext context, {required bool hidden}) => Padding(
    padding: const EdgeInsets.fromLTRB(22, 0, 22, 14),
    child: Notice(
      Icons.edit_note,
      'Your text is not saved.',
      hidden
          ? 'It comes back when the test can be used again, while this window is open.'
          : 'Do you want to give it up?',
      action: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (leaving != null)
            TextButton(
              focusNode: _keep,
              onPressed: () => setState(() => leaving = null),
              child: const Text('Keep it'),
            ),
          TextButton(
            style: TextButton.styleFrom(
              foregroundColor: Theme.of(context).colorScheme.error,
            ),
            onPressed: () {
              final then = leaving;
              setState(close);
              then?.call();
            },
            child: const Text('Give it up'),
          ),
        ],
      ),
    ),
  );

  Widget _case(BuildContext context, SeenCase? seen) {
    final colors = Theme.of(context).colorScheme;
    final data = seen?.data, status = data?['status'] as String?;
    final reason = data?['unavailable'];
    final ready = data != null && reason == null && data['expected'] != null;
    Widget lone(IconData icon, String title, String text) => Padding(
      padding: const EdgeInsets.symmetric(horizontal: 22),
      child: EmptyPart(icon, title, text),
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ScreenHead(
          'Test case',
          onBack: () => leave(widget.onBack),
          actions: [
            if (status != null) caseChip(status, colors),
            if (ready && status == 'confirmed' && seen!.heldBack)
              const StateChip(Icons.visibility_off_outlined, 'Held back'),
            if (data != null && reason == null)
              TextButton(
                onPressed: toChat
                    ? null
                    : () => unawaited(openChat(data['chatId'] as String)),
                child: const Text('Open chat'),
              ),
            if (data != null)
              ConfirmDeleteButton(
                tooltip: 'Delete this test and its results. The mark on the answer stays.',
                label: 'Delete test',
                onConfirmed: busy
                    ? null
                    : () => unawaited(
                        send(
                          () => widget.api.deleteTestCase(widget.id),
                          (_) => widget.onDone(
                            'The test is deleted.',
                            next: ready && waits,
                          ),
                          refused: refused,
                        ),
                      ),
              ),
          ],
        ),
        if (done case final done?) DoneLine(done),
        for (final line in [
          staleNotice(shown: seen != null),
          if (notice case (final strong, final text))
            Notice(Icons.sync_problem, strong, text),
        ])
          if (line != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(22, 0, 22, 10),
              child: line,
            ),
        if (gone)
          lone(
            Icons.link_off,
            'This test is gone',
            'It was deleted, or the chat that it came from.',
          )
        else if (seen == null)
          if (error == null)
            const LinearProgressIndicator()
          else
            const SizedBox()
        else if (reason != null)
          lone(
            reason == 'trash' ? Icons.delete_outline : Icons.link_off,
            'This test cannot be used now',
            whyUnavailable(reason),
          )
        else if (!ready)
          lone(
            Icons.hourglass_empty,
            'Relay is still preparing this test',
            'It appears here by itself when it is ready.',
          )
        else ...[
          Expanded(
            child: LayoutBuilder(
              builder: (context, size) => SingleChildScrollView(
                // So that Page Down works wherever the keyboard is.
                primary: true,
                padding: const EdgeInsets.fromLTRB(22, 0, 22, 16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  spacing: 14,
                  children: [
                    ?whatWentWrong(seen),
                    if (size.maxWidth >= 860)
                      Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        spacing: 26,
                        children: [
                          Expanded(child: _happened(context, seen)),
                          Expanded(child: _checks(context, seen)),
                        ],
                      )
                    else ...[
                      _happened(context, seen),
                      _checks(context, seen),
                    ],
                  ],
                ),
              ),
            ),
          ),
          const Divider(),
          CaseDecisions(seen: seen, busy: busy, onDecide: decide),
        ],
      ],
    );
  }

  Widget _happened(BuildContext context, SeenCase seen) {
    final theme = Theme.of(context), small = theme.textTheme.bodySmall!;
    final source = seen.source;
    final said = source == null ? null : seen.message(source);
    Widget part(String title, List<Widget> children) => Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 6,
      children: [
        Text(title, style: theme.textTheme.titleSmall),
        ...children,
      ],
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 18,
      children: [
        CaseStory(seen),
        part('The message that decided it', [
          CaseCard(
            children: [
              Text(
                said == null
                    ? 'Nobody has chosen one yet.'
                    : said['unavailable'] == null
                    ? '“${said['text']}”'
                    : whyNoText(said['unavailable']),
                maxLines: 4,
                overflow: TextOverflow.ellipsis,
              ),
              if (said?['at'] case final String at)
                Text(shortTime(at), style: small),
              Align(
                alignment: Alignment.centerLeft,
                child: TextButton(
                  onPressed: busy
                      ? null
                      : () => setState(() {
                          choosing = true;
                          notice = null;
                        }),
                  child: Text(
                    said == null
                        ? 'Choose a message'
                        : 'Choose another message',
                  ),
                ),
              ),
            ],
          ),
        ]),
        part('What can be tried again', [
          for (final (kind, name, asks) in const [
            (
              'retrieval',
              'Finding it:',
              'could Relay have found the right value in what it had?',
            ),
            (
              'manager',
              'Saving it:',
              'would another memory have saved it in time?',
            ),
          ])
            _tried(context, name, asks, seen.data['missing'][kind] as List),
        ]),
        CaseReports(
          reports: seen.reports,
          busy: busy,
          onSplit: (reports) => unawaited(
            send(
              () => widget.api.splitTestCase(widget.id, reports),
              (data) => widget.onOpen(data['id'] as String),
              refused: refused,
            ),
          ),
        ),
      ],
    );
  }

  Widget _tried(BuildContext context, String name, String asks, List lacks) {
    final theme = Theme.of(context), colors = theme.colorScheme;
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 8,
      children: [
        lacks.isEmpty
            ? Icon(Icons.check_circle, color: colors.right)
            : Icon(Icons.warning_amber_rounded, color: colors.late),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text.rich(
                TextSpan(
                  children: [
                    TextSpan(
                      text: '$name ',
                      style: const TextStyle(fontWeight: FontWeight.w600),
                    ),
                    TextSpan(text: asks),
                  ],
                ),
              ),
              Text(
                lacks.isEmpty
                    ? 'Ready'
                    : 'Not ready: ${{for (final word in lacks) whatItLacks('$word')}.join('; ')}.',
                style: theme.textTheme.bodySmall,
              ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _checks(BuildContext context, SeenCase seen) {
    final theme = Theme.of(context), checks = seen.checks;
    final open = checks.where(
      (check) => check['verified'] != true && seen.counts(check),
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 10,
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                'What would have been right?',
                style: theme.textTheme.titleSmall,
              ),
            ),
            if (open.length > 1)
              TextButton(
                onPressed: busy
                    ? null
                    : () => put([
                        for (final check in checks)
                          seen.counts(check)
                              ? {...check, 'verified': true}
                              : check,
                      ]),
                child: const Text('Tick all'),
              ),
          ],
        ),
        Text(
          checks.isEmpty
              ? 'Relay proposes nothing here. Choose the message that decided it, or add a question.'
              : '${seen.data['expected']['by'] == 'user' ? '' : 'Relay proposes these. '}Tick each one that is correct. Only ticked ones count.',
          style: theme.textTheme.bodySmall,
        ),
        for (final check in checks)
          CheckCard(
            key: ValueKey(check['id']),
            seen: seen,
            check: check,
            counts: seen.counts(check),
            onTick: busy
                ? null
                : (on) => put([
                    for (final item in checks)
                      item == check ? {...check, 'verified': on} : item,
                  ]),
            onEdit: busy ? null : () => edit(check),
            onRemove: busy
                ? null
                : () => put([
                    for (final item in checks)
                      if (item != check) item,
                  ]),
          ),
        if (checks.length < 20)
          Align(
            alignment: Alignment.centerLeft,
            child: TextButton.icon(
              onPressed: busy ? null : () => edit(null),
              icon: const Icon(Icons.add, size: 16),
              label: const Text('Add a question'),
            ),
          ),
      ],
    );
  }

  void edit(Json? check) => setState(() {
    draft = CheckDraft(seen!, check);
    notice = null;
    done = null;
  });
}
