import 'dart:async';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'area_capture.dart';
import 'chat_dock.dart';
import 'pages/pages.dart';
import 'provider_settings.dart';
import 'relay_records.dart';
import 'workspace.dart';
import 'workspace_style.dart';
import 'workspace_menu.dart';

/// What the next message is made of, kept while the panel is closed
/// (closing unmounts it): the draft, saved 300 ms after each change and on
/// dispose; the transcript selection, dropped by [follow] once its pane hides
/// or the page has a newer selection; the messages' scroll. [follow] also
/// decides whether the transcript shows and which pane is open. Does nothing
/// once disposed. A new transcript selection and a refreshed page selection
/// notify its listeners, as the shell's `setState` did, so the shell redraws
/// as before; [follow] runs during the shell's build and never notifies.
class ChatInput extends ChangeNotifier {
  ChatInput(
    this.workspace,
    this._layout,
    this._capture,
    String draft,
    this._saveDraft,
  ) : _draft = TextEditingController(text: draft) {
    _draft.addListener(_save);
  }
  final Workspace workspace;
  final ChatLayout _layout;
  final AreaCapture _capture;
  final Future<void> Function(String) _saveDraft;
  final TextEditingController _draft;
  final _messagesScroll = ScrollController();
  final _composer = FocusNode();
  Timer? _saveTimer;
  ({String pane, String text, String page})? _transcriptSelection;
  bool _transcriptShown = false;
  String? _transcriptPane;
  String _onPage = '';
  bool _disposed = false;
  bool _asking = false;
  Workspace get w => workspace;

  /// The message being written.
  TextEditingController get draft => _draft;

  /// The message box's keyboard focus.
  FocusNode get composer => _composer;

  bool get _permitted => w.allowedApps.any((app) => app.id == w.active?.appId);
  bool get _readable => _permitted && w.active?.page?.context != null;

  /// The open page that goes with the message, by its title; null when none
  /// does.
  String? get page => _readable && w.includeContext ? w.active!.title : null;

  /// The user left out an open page that could go with the message.
  bool get pageLeftOut => _readable && !w.includeContext;

  /// Puts the cursor in the message box once chat, just opened, shows it.
  void write() => WidgetsBinding.instance.addPostFrameCallback((_) {
    if (!_disposed) _composer.requestFocus();
  });

  /// The conversation's messages; a sent message scrolls them to the newest.
  ScrollController get messages => _messagesScroll;

  /// Desktop only. The transcript shows: on a desktop, for a YouTube video
  /// in the selected Browser tab.
  bool get transcriptShown => _transcriptShown;

  /// Desktop only. The open transcript pane's key, for its tab and video;
  /// null while no transcript pane shows.
  String? get transcriptPane => _transcriptPane;

  /// Desktop only. The text the user selected in the transcript, sent as the
  /// next message's selection.
  String? get transcriptSelection => _transcriptSelection?.text;

  /// Desktop only. The user selected [text] in the transcript, or pressed in
  /// it to start over (null). The selection is tied to the pane and the page's selection
  /// [follow] last saw.
  void transcriptSelected(String? text) {
    _transcriptSelection = text == null
        ? null
        : (pane: _transcriptPane!, text: text, page: _onPage);
    notifyListeners();
  }

  void _save() {
    _saveTimer?.cancel();
    _saveTimer = Timer(
      const Duration(milliseconds: 300),
      () => _saveDraft(_draft.text),
    );
  }

  /// Saves the draft at once, as before an update restarts the app.
  Future<void> flush() async {
    _saveTimer?.cancel();
    await _saveDraft(_draft.text);
  }

  /// Follows the selected [tab] on every shell build, before the panel reads
  /// the transcript selection: works out whether the transcript shows (on a
  /// [desktop], for a YouTube video in a Browser tab) and which pane is open,
  /// and drops a transcript selection that applies no longer, even while chat
  /// is closed.
  void follow(WorkspaceTab? tab, {required bool desktop}) {
    final browser = tab?.page?.browser;
    final video = desktop && browser != null
        ? youtubeVideoId(tab!.page!.url)
        : null;
    _transcriptShown = video != null;
    _transcriptPane = video != null && _layout.transcriptOpen
        ? '${tab!.id} $video'
        : null;
    final onPage = tab?.page?.context?['selection'] as String? ?? '';
    // A transcript selection applies only while its pane is showing and until
    // the user selects something newer on the page.
    if (_transcriptSelection case final kept?
        when kept.pane != _transcriptPane ||
            (onPage.isNotEmpty && onPage != kept.page)) {
      _transcriptSelection = null;
    }
    _onPage = onPage;
  }

  /// The attachment cannot go to the chosen model, which takes no pictures.
  bool get pictureRefused =>
      _capture.attachment != null && w.provider['supportsImageInput'] != true;

  /// A question asked again is on its way, perhaps still without its
  /// screenshot. No other message goes before it.
  bool get asking => _asking;

  /// There is a message, and nothing holds it back.
  bool get canSend =>
      _draft.text.trim().isNotEmpty && !w.busy && !_asking && !pictureRefused;

  /// Sends the draft with the attachment and the transcript selection, when it
  /// can go ([canSend]). The draft clears unless the user
  /// changed it meanwhile; a failure keeps it.
  Future<void> send() async {
    if (!canSend) return;
    final text = _draft.text;
    final attachment = _capture.attachment;
    try {
      await w.send(
        text,
        capture: attachment,
        selection: _transcriptSelection?.text,
      );
      if (!_disposed) _capture.sent(attachment);
      if (!_disposed && _draft.text == text) {
        _draft.clear();
        if (_messagesScroll.hasClients) _messagesScroll.jumpTo(0);
      }
    } catch (_) {}
  }

  /// Sends [question], a suggested one, as it stands. The draft stays.
  Future<void> ask(String question) async {
    if (w.busy || _asking) return;
    try {
      await w.send(question, selection: transcriptSelection);
    } catch (_) {}
  }

  /// Asks [question] once more as a new message, with the page as it is now and
  /// the screenshot it had. The draft and its attachment stay.
  Future<void> sendAgain(ChatMessage question) async {
    if (w.busy || _asking) return;
    _asking = true;
    notifyListeners();
    final conversation = w.conversationId;
    try {
      final capture = question.hasCapture
          ? (
              appId: question.appId!,
              bytes: await w.api.capture(conversation!, question.id!),
            )
          : null;
      if (_disposed || w.conversationId != conversation) return;
      await w.send(
        question.text,
        capture: capture,
        selection: transcriptSelection,
      );
      if (!_disposed && _messagesScroll.hasClients) _messagesScroll.jumpTo(0);
    } catch (e) {
      w.error = e.toString();
      w.changed();
    } finally {
      _asking = false;
      if (!_disposed) notifyListeners();
    }
  }

  /// A conversation was chosen: the draft clears; the caller redraws.
  void clear() => _draft.clear();

  /// The field was tapped: an included page that the selected bot may read
  /// reads its selection again, and the shell redraws to label it.
  Future<void> refreshSelection() async {
    if (w.includeContext &&
        w.allowedApps.any((app) => app.id == w.active?.appId)) {
      await w.active?.page?.refreshSelection();
      if (!_disposed) notifyListeners();
    }
  }

  /// Saves the draft once more and releases the field and the scroll.
  @override
  void dispose() {
    _disposed = true;
    _saveTimer?.cancel();
    unawaited(_saveDraft(_draft.text));
    _draft.dispose();
    _messagesScroll.dispose();
    _composer.dispose();
    super.dispose();
  }
}

/// The message box: what goes with the message, the message, and below it the
/// model with its settings, area capture and Send, or Stop while Relay works.
class Composer extends StatelessWidget {
  const Composer(
    this.input,
    this.capture,
    this.actions, {
    super.key,
    required this.modelMenu,
    required this.say,
  });
  final ChatInput input;
  final AreaCapture capture;
  final ShellActions actions;
  final MenuController modelMenu;

  /// Shows a short notice above the box.
  final ValueChanged<String> say;
  Workspace get w => input.workspace;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final page = input._permitted ? w.active?.page : null;
    return ListenableBuilder(
      listenable: input.composer,
      builder: (context, child) => Container(
        decoration: BoxDecoration(
          color: colors.surfaceContainerLowest,
          borderRadius: BorderRadius.circular(12),
          border: Border.all(
            color: input.composer.hasFocus ? colors.primary : colors.secondary,
          ),
          boxShadow: [
            if (input.composer.hasFocus)
              BoxShadow(
                color: Color.alphaBlend(
                  colors.primary.withValues(alpha: .18),
                  colors.surface,
                ),
                spreadRadius: 3,
              ),
          ],
        ),
        child: child,
      ),
      child: Material(
        type: MaterialType.transparency,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (page?.context != null || capture.attachment != null)
              Padding(
                padding: const EdgeInsets.fromLTRB(10, 10, 10, 0),
                child: Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    if (page?.context case final shown?)
                      _PageChip(
                        workspace: w,
                        selection:
                            input.transcriptSelection ??
                            shown['selection'] as String?,
                      ),
                    if (capture.attachment case final shot?)
                      _ScreenshotChip(
                        capture,
                        'Screenshot of ${w.apps.where((app) => app.id == shot.appId).firstOrNull?.name ?? shot.appId}',
                      ),
                  ],
                ),
              ),
            if (input.pictureRefused)
              Padding(
                padding: const EdgeInsets.fromLTRB(14, 8, 14, 0),
                child: Semantics(
                  liveRegion: true,
                  child: Text(
                    '${w.provider['model'] ?? 'This model'} takes no '
                    'pictures. Pick another model or remove the screenshot.',
                    style: TextStyle(
                      fontSize: 12,
                      height: 18 / 12,
                      color: colors.error,
                    ),
                  ),
                ),
              ),
            _field(),
            Padding(
              padding: const EdgeInsets.fromLTRB(8, 4, 8, 8),
              child: Row(
                spacing: 2,
                children: [
                  Expanded(
                    child: Align(
                      alignment: AlignmentDirectional.centerStart,
                      child: ModelMenu(
                        w,
                        modelMenu,
                        onSettings: () => actions.run(WorkspaceAction.provider),
                      ),
                    ),
                  ),
                  if (w.busy)
                    _stop(theme)
                  else ...[
                    // Manual area capture stays off on Android.
                    if (!Platform.isAndroid && page?.canCapture == true)
                      IconButton(
                        tooltip: 'Capture an area',
                        icon: const Icon(Icons.crop_free, size: 18),
                        color: colors.onSurfaceVariant,
                        onPressed: capture.busy ? null : capture.start,
                      ),
                    _send(theme),
                  ],
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _field() => Focus(
    onKeyEvent: (_, event) {
      if (event is KeyDownEvent &&
          event.logicalKey == LogicalKeyboardKey.enter &&
          !HardwareKeyboard.instance.isShiftPressed &&
          !input.draft.value.composing.isValid) {
        if (w.busy && input.draft.text.trim().isNotEmpty) {
          say('Relay is still working. Your message is kept here.');
        }
        unawaited(input.send());
        return KeyEventResult.handled;
      }
      return KeyEventResult.ignored;
    },
    child: Semantics(
      label: 'Message',
      child: TextField(
        key: const ValueKey('message-box'),
        controller: input.draft,
        focusNode: input.composer,
        onTap: input.refreshSelection,
        minLines: 2,
        maxLines: 6,
        style: const TextStyle(fontSize: 14, height: 22 / 14, letterSpacing: 0),
        decoration: InputDecoration(
          hintText: _hint,
          hintMaxLines: 1,
          border: InputBorder.none,
          enabledBorder: InputBorder.none,
          focusedBorder: InputBorder.none,
          filled: false,
          contentPadding: const EdgeInsets.fromLTRB(14, 10, 14, 4),
        ),
        textInputAction: TextInputAction.newline,
      ),
    ),
  );

  String get _hint {
    if (w.busy) return 'Write your next message while Relay works';
    if (w.snapshot?.messages.isNotEmpty == true) return 'Ask a follow-up';
    return switch (input.page) {
      final page? => 'Ask about $page',
      null => 'Ask Relay',
    };
  }

  // No tooltip: an open one takes Esc before the panel does, and after a click
  // on Send the mouse rests here.
  Widget _stop(ThemeData theme) => OutlinedButton.icon(
    onPressed: w.stop,
    style: OutlinedButton.styleFrom(
      foregroundColor: theme.colorScheme.onSurface,
      side: BorderSide(color: theme.colorScheme.secondary),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
      padding: const EdgeInsets.fromLTRB(10, 0, 14, 0),
      minimumSize: Size(0, pressHeight(theme, 36)),
      visualDensity: VisualDensity.standard,
    ),
    icon: const Icon(Icons.stop_rounded, size: 16),
    label: const Text(
      'Stop',
      style: TextStyle(fontSize: 13, fontWeight: FontWeight.w500),
    ),
  );

  Widget _send(ThemeData theme) => ListenableBuilder(
    listenable: input.draft,
    builder: (context, _) => IconButton.filled(
      tooltip: 'Send message',
      onPressed: input.canSend ? input.send : null,
      style: IconButton.styleFrom(
        fixedSize: Size.square(pressHeight(theme, 36)),
        minimumSize: Size.square(pressHeight(theme, 36)),
        padding: EdgeInsets.zero,
        visualDensity: VisualDensity.standard,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
        backgroundColor: theme.colorScheme.primary,
        foregroundColor: theme.colorScheme.onPrimary,
        disabledBackgroundColor: theme.hoverColor,
        disabledForegroundColor: theme.colorScheme.onSurfaceVariant,
      ),
      icon: const Icon(Icons.arrow_upward_rounded, size: 19),
    ),
  );
}

/// The open page, or the text selected on it, which goes with the message
/// unless the user presses the chip to leave it out.
class _PageChip extends StatelessWidget {
  const _PageChip({required this.workspace, required this.selection});
  final Workspace workspace;
  final String? selection;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final included = workspace.includeContext;
    final ink = included ? colors.primary : colors.onSurfaceVariant;
    final title = workspace.active!.title;
    final shape = RoundedRectangleBorder(
      borderRadius: BorderRadius.circular(8),
      side: BorderSide(
        color: included ? colors.primaryContainer : colors.outlineVariant,
      ),
    );
    return Tooltip(
      message: included
          ? 'Relay can see this page. Click to leave it out.'
          : 'Click to let Relay see this page.',
      child: Semantics(
        button: true,
        toggled: included,
        child: Material(
          color: included ? colors.primaryContainer : Colors.transparent,
          shape: shape,
          child: InkWell(
            customBorder: shape,
            onTap: () {
              workspace
                ..includeContext = !included
                ..changed();
            },
            child: ConstrainedBox(
              constraints: BoxConstraints(minHeight: pressHeight(theme, 28)),
              child: Padding(
                padding: const EdgeInsets.fromLTRB(6, 4, 10, 4),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  spacing: 6,
                  children: [
                    Icon(
                      included ? Icons.check : Icons.add,
                      size: 14,
                      color: ink,
                    ),
                    Flexible(
                      child: Text(
                        switch (selection) {
                          _ when !included => 'Include $title',
                          final text? when text.isNotEmpty => '“$text”',
                          _ => title,
                        },
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 12,
                          height: 18 / 12,
                          letterSpacing: 0,
                          color: ink,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// The captured area that goes with the message; the picture flies here.
class _ScreenshotChip extends StatelessWidget {
  const _ScreenshotChip(this.capture, this.about);
  final AreaCapture capture;

  /// Names the app in the picture.
  final String about;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final side = pressHeight(theme, 26);
    return Container(
      padding: const EdgeInsetsDirectional.only(start: 6),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: theme.colorScheme.outlineVariant),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        spacing: 6,
        children: [
          SizedBox(
            key: capture.slot,
            width: 32,
            height: 20,
            // Hidden while the captured picture is still flying here.
            child: Opacity(
              opacity: capture.flying ? 0 : 1,
              child: Image.memory(
                capture.attachment!.bytes,
                fit: BoxFit.contain,
                // A thumbnail-sized decode keeps the landing smooth.
                cacheWidth: (32 * MediaQuery.devicePixelRatioOf(context))
                    .round(),
              ),
            ),
          ),
          Tooltip(
            message: about,
            child: const Text(
              'Screenshot',
              style: TextStyle(fontSize: 12, letterSpacing: 0),
            ),
          ),
          IconButton(
            tooltip: 'Remove screenshot',
            style: IconButton.styleFrom(
              fixedSize: Size.square(side),
              minimumSize: Size.square(side),
              padding: EdgeInsets.zero,
              visualDensity: VisualDensity.standard,
              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(7),
              ),
            ),
            icon: const Icon(Icons.close, size: 14),
            onPressed: capture.remove,
          ),
        ],
      ),
    );
  }
}
