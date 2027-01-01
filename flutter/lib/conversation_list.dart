// The conversations the user can open: beside the chat when its panel is wide,
// over it when it is narrow.
import 'dart:async';

import 'package:flutter/semantics.dart';
import 'package:material_ui/material_ui.dart';

import 'relay_api.dart';
import 'workspace.dart';
import 'workspace_style.dart';

/// The conversations the user can open, or those in Trash, as last asked for.
/// Loads only while something shows them ([watch]), again when the shown chat
/// is saved, renamed or moved, and drops late answers. The shell owns it: the
/// list, the new conversation's recent ones and Android's Back share it. The
/// search, the bot filter and Trash belong to the shown list ([enter]).
class ConversationList extends ChangeNotifier {
  ConversationList(this.workspace, this._onChosen) {
    workspace.addListener(_follow);
  }
  final Workspace workspace;

  /// The shell's part after another chat was opened from here.
  final VoidCallback _onChosen;

  /// What the user types to find a conversation.
  final search = TextEditingController();
  Timer? _typing;
  List<Conversation> _found = [], _all = [];
  String? _scope, _error;
  bool _open = false, _trash = false, _loading = false, _working = false;
  bool _disposed = false;
  int _watchers = 0, _lists = 0, _request = 0;
  late var _shown = _shownChat;

  /// Covers the chat, in a panel too narrow to show both.
  bool get isOpen => _open;
  bool get trash => _trash;
  bool get loading => _loading || _working;

  /// A change to a conversation is on its way.
  bool get working => _working;

  /// Why the conversations could not load.
  String? get error => _error;

  /// Whose conversations show: a bot's id, '' for chats without a bot, '*' for
  /// all. Follows the chat's bot until the user chooses.
  String get scope => _scope ?? workspace.selectedBotId ?? '';
  set scope(String value) {
    _scope = value;
    notifyListeners();
  }

  List<Conversation> get items => [
    for (final item in _found)
      if (scope == '*' || (item.botId ?? '') == scope) item,
  ];

  /// The newest few of the chat's own bot, pinned or not and whatever the list
  /// shows.
  List<Conversation> get recent {
    final bot = workspace.selectedBotId ?? '';
    final all = _all.where((item) => (item.botId ?? '') == bot).toList()
      ..sort((a, b) => (b.createdAt ?? '').compareTo(a.createdAt ?? ''));
    return all.take(3).toList();
  }

  (String?, String?, String?) get _shownChat => (
    workspace.conversationId,
    workspace.snapshot?.conversation?.title,
    workspace.project?.id,
  );

  void _follow() {
    final now = _shownChat;
    if (now == _shown) return;
    // Another chat shows, so the list makes room; moving the shown one to
    // Trash leaves the user in the list.
    final other = now.$1 != _shown.$1;
    _shown = now;
    if (other && !_working && _open) close();
    if (_watchers > 0) unawaited(load());
  }

  /// Something shows conversations, until it calls [unwatch].
  void watch() {
    // After the build this is called in.
    if (_watchers++ == 0) scheduleMicrotask(load);
  }

  void unwatch() => _watchers--;

  /// A list shows, until it calls [leave].
  void enter() {
    _lists++;
    watch();
  }

  /// The list is gone, closed or by a change of the panel's width, and its
  /// search, filter and Trash with it. When it moved beside the chat, the other
  /// one has entered already. Runs as the tree is torn down and tells nobody
  /// until after it.
  void leave() {
    unwatch();
    if (--_lists > 0) return;
    _typing?.cancel();
    search.clear();
    _scope = null;
    _trash = _loading = false;
    _request++;
    _found = _all;
    scheduleMicrotask(() {
      if (_watchers > 0) unawaited(load());
    });
  }

  void open() {
    _open = true;
    _loading = true;
    notifyListeners();
    // Else the list loads as it shows ([watch]).
    if (_watchers > 0) unawaited(load());
  }

  void close() {
    _open = false;
    notifyListeners();
  }

  /// The panel closed, or is wide enough to show the list beside the chat.
  /// Runs in a build and tells nobody.
  void uncover() => _open = false;

  void typed() {
    _typing?.cancel();
    _request++;
    _typing = Timer(const Duration(milliseconds: 250), load);
  }

  void showTrash(bool value) {
    _typing?.cancel();
    _trash = value;
    _found = [];
    unawaited(load());
  }

  Future<void> load() async {
    if (_disposed) return;
    final request = ++_request, query = search.text, trash = _trash;
    _loading = true;
    _error = null;
    notifyListeners();
    List<Conversation>? result;
    Object? failure;
    try {
      result = await workspace.conversations(query: query, trash: trash);
    } catch (e) {
      failure = e;
    }
    if (_disposed || request != _request) return;
    _loading = false;
    _error = failure?.toString();
    if (result != null) {
      _found = result;
      if (query.trim().isEmpty && !trash) _all = result;
    }
    notifyListeners();
  }

  /// Runs [change] and loads again; false when it failed, with the reason where
  /// the chat shows its errors.
  Future<bool> _change(Future<void> Function() change) async {
    if (_working) return false;
    _working = true;
    notifyListeners();
    var done = true;
    try {
      await change();
    } catch (e) {
      done = false;
      workspace.error = e.toString();
      workspace.changed();
    }
    _working = false;
    if (_disposed) return done;
    notifyListeners();
    if (_watchers > 0) unawaited(load());
    return done;
  }

  /// Shows the conversation, and the chat in place of the list.
  Future<void> choose(String id) async {
    final done = await _change(() => workspace.selectConversation(id));
    if (!done || _disposed) return;
    if (_open) close();
    _onChosen();
  }

  Future<bool> pin(Conversation item) =>
      _change(() => workspace.pinConversation(item.id, !item.pinned));

  /// The shown chat gives way to a new one.
  Future<bool> moveToTrash(String id) async {
    final shown = id == workspace.conversationId;
    final done = await _change(() async {
      await workspace.trashConversation(id);
      _all = [..._all.where((item) => item.id != id)];
    });
    if (done && shown && !_disposed) _onChosen();
    return done;
  }

  Future<bool> restore(String id) =>
      _change(() => workspace.restoreConversation(id));

  @override
  void dispose() {
    _disposed = true;
    _typing?.cancel();
    workspace.removeListener(_follow);
    search.dispose();
    super.dispose();
  }
}

/// The list itself, with its search and Trash. [onClose] is null beside the
/// chat, where the list always shows.
class ConversationRail extends StatefulWidget {
  const ConversationRail(
    this.list, {
    super.key,
    required this.searching,
    required this.onNew,
    required this.onTrash,
    this.onClose,
  });
  final ConversationList list;

  /// The search field's keyboard focus.
  final FocusNode searching;
  final ValueChanged<String> onTrash;
  final VoidCallback onNew;
  final VoidCallback? onClose;

  @override
  State<ConversationRail> createState() => _ConversationRailState();
}

class _ConversationRailState extends State<ConversationRail> {
  ConversationList get list => widget.list;
  Workspace get w => list.workspace;

  @override
  void initState() {
    super.initState();
    list.enter();
  }

  @override
  void dispose() {
    list.leave();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), colors = theme.colorScheme;
    return Semantics(
      container: true,
      label: 'Conversations',
      child: Material(
        color: colors.surfaceContainerHighest,
        child: IconButtonTheme(
          data: IconButtonThemeData(
            style: IconButton.styleFrom(
              foregroundColor: colors.onSurfaceVariant,
              minimumSize: Size(pressHeight(theme, 32), pressHeight(theme, 36)),
              padding: EdgeInsets.zero,
              visualDensity: VisualDensity.standard,
              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(8),
              ),
            ),
          ),
          child: ListenableBuilder(listenable: list, builder: _content),
        ),
      ),
    );
  }

  Widget _content(BuildContext context, Widget? _) {
    final theme = Theme.of(context), colors = theme.colorScheme;
    final muted = TextStyle(
      fontSize: 13,
      height: 20 / 13,
      color: colors.onSurfaceVariant,
    );
    final items = list.items;
    return Padding(
      padding: const EdgeInsets.all(12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _head(theme),
          const SizedBox(height: 10),
          if (list.trash)
            Padding(
              padding: const EdgeInsets.fromLTRB(8, 0, 8, 10),
              child: Text(
                'Conversations can be restored for 24 hours.',
                style: muted,
              ),
            )
          else
            _search(theme),
          if (w.bots.isNotEmpty) _filter(theme),
          SizedBox(
            height: 2,
            child: list.loading
                ? const LinearProgressIndicator(minHeight: 2)
                : null,
          ),
          if (list.error case final error?)
            Padding(
              padding: const EdgeInsetsDirectional.only(start: 8),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      error,
                      style: muted.copyWith(color: colors.error),
                    ),
                  ),
                  TextButton(onPressed: list.load, child: const Text('Retry')),
                ],
              ),
            ),
          Expanded(
            child: items.isEmpty
                ? Padding(
                    padding: const EdgeInsets.fromLTRB(10, 12, 10, 0),
                    child: list.loading || list.error != null
                        ? null
                        : Text(
                            list.trash
                                ? 'Trash is empty.'
                                : list.search.text.trim().isEmpty
                                ? 'No conversations yet.'
                                : 'No conversation matches. Try another word '
                                      'from its title or messages.',
                            style: muted,
                          ),
                  )
                : ListView.builder(
                    padding: const EdgeInsets.symmetric(vertical: 6),
                    itemCount: items.length,
                    itemBuilder: (context, index) =>
                        _row(theme, items[index], muted),
                  ),
          ),
          if (!list.trash)
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: TextButton.icon(
                style: TextButton.styleFrom(
                  foregroundColor: colors.onSurfaceVariant,
                  minimumSize: Size(0, pressHeight(theme, 36)),
                  padding: const EdgeInsets.symmetric(horizontal: 10),
                  visualDensity: VisualDensity.standard,
                ),
                onPressed: list.working ? null : () => list.showTrash(true),
                icon: const Icon(Icons.delete_outline, size: 16),
                label: const Text('Trash', style: TextStyle(fontSize: 13)),
              ),
            ),
        ],
      ),
    );
  }

  Widget _head(ThemeData theme) => Row(
    spacing: 4,
    children: [
      if (list.trash)
        IconButton(
          tooltip: 'Back to conversations',
          icon: const Icon(Icons.arrow_back, size: 18),
          onPressed: list.working ? null : () => list.showTrash(false),
        ),
      Expanded(
        child: Padding(
          padding: EdgeInsetsDirectional.only(start: list.trash ? 0 : 8),
          child: Semantics(
            header: true,
            child: Text(
              list.trash ? 'Trash' : 'Conversations',
              style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
            ),
          ),
        ),
      ),
      if (!list.trash)
        _headButton(
          'New conversation',
          const Icon(Icons.edit_square, size: 17),
          list.working || w.sending ? null : widget.onNew,
        ),
      if (widget.onClose case final close?)
        _headButton(
          'Back to the chat',
          const Icon(Icons.close, size: 18),
          close,
        ),
    ],
  );

  /// Over the chat it has no tooltip: the mouse that opened the list rests
  /// here, and an open tooltip would take the Esc that closes the list.
  Widget _headButton(String name, Icon icon, VoidCallback? onPressed) =>
      Semantics(
        label: widget.onClose == null ? null : name,
        child: IconButton(
          tooltip: widget.onClose == null ? name : null,
          icon: icon,
          onPressed: onPressed,
        ),
      );

  Widget _search(ThemeData theme) {
    final colors = theme.colorScheme;
    OutlineInputBorder edge(Color color) => OutlineInputBorder(
      borderRadius: BorderRadius.circular(8),
      borderSide: BorderSide(color: color),
    );
    return Semantics(
      label: 'Search conversations',
      child: TextField(
        controller: list.search,
        focusNode: widget.searching,
        style: const TextStyle(fontSize: 13, letterSpacing: 0),
        textInputAction: TextInputAction.search,
        decoration: InputDecoration(
          hintText: 'Search conversations',
          fillColor: colors.surfaceContainerLowest,
          constraints: BoxConstraints(minHeight: pressHeight(theme, 36)),
          contentPadding: const EdgeInsets.symmetric(
            horizontal: 12,
            vertical: 10,
          ),
          enabledBorder: edge(colors.secondary),
          focusedBorder: edge(colors.primary),
        ),
        onChanged: (_) => list.typed(),
      ),
    );
  }

  Widget _filter(ThemeData theme) => Padding(
    padding: const EdgeInsets.fromLTRB(8, 4, 0, 4),
    child: Semantics(
      label: 'Conversations for',
      child: DropdownButton<String>(
        value: list.scope,
        isExpanded: true,
        isDense: theme.platform != TargetPlatform.android,
        underline: const SizedBox.shrink(),
        style: TextStyle(fontSize: 13, color: theme.colorScheme.onSurface),
        items: [
          for (final (id, name) in [
            ('', 'Personal chat'),
            ('*', 'All conversations'),
            for (final bot in w.bots)
              (bot['id'] as String, bot['name'] as String),
          ])
            DropdownMenuItem(
              value: id,
              child: Text(name, maxLines: 1, overflow: TextOverflow.ellipsis),
            ),
        ],
        onChanged: list.working ? null : (value) => list.scope = value!,
      ),
    ),
  );

  Widget _row(ThemeData theme, Conversation item, TextStyle muted) {
    final colors = theme.colorScheme;
    final here = !list.trash && item.id == w.conversationId;
    final at = DateTime.tryParse(
      (list.trash ? item.trashedAt : item.createdAt) ?? '',
    );
    return Material(
      key: ValueKey(item.id),
      color: here ? colors.secondaryContainer : Colors.transparent,
      borderRadius: BorderRadius.circular(8),
      clipBehavior: Clip.antiAlias,
      child: Row(
        children: [
          Expanded(
            child: Semantics(
              selected: here,
              child: InkWell(
                onTap: list.trash || list.working || w.sending
                    ? null
                    : () => list.choose(item.id),
                child: ConstrainedBox(
                  constraints: BoxConstraints(
                    minHeight: pressHeight(theme, 36),
                  ),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 8,
                    ),
                    child: Column(
                      mainAxisAlignment: MainAxisAlignment.center,
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          item.title ?? 'New conversation',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 13,
                            height: 20 / 13,
                            fontWeight: here ? FontWeight.w600 : null,
                          ),
                        ),
                        Text(
                          [
                            ?item.project?.name,
                            if (at != null) timeAgo(at),
                          ].join(', '),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: muted.copyWith(fontSize: 12, height: 18 / 12),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ),
          if (list.trash)
            IconButton(
              tooltip: 'Restore conversation',
              icon: const Icon(Icons.restore, size: 17),
              onPressed: list.working ? null : () => list.restore(item.id),
            )
          else ...[
            // A pinned conversation is listed first and never auto-cleaned.
            IconButton(
              tooltip: item.pinned ? 'Unpin conversation' : 'Pin conversation',
              color: item.pinned ? colors.primary : null,
              icon: Icon(
                item.pinned ? Icons.push_pin : Icons.push_pin_outlined,
                size: 15,
              ),
              onPressed: list.working ? null : () => list.pin(item),
            ),
            ConstrainedBox(
              // With large text the red button wraps and leaves the title room.
              constraints: const BoxConstraints(maxWidth: 200),
              child: ConfirmDeleteButton(
                tooltip: 'Move conversation to Trash',
                label: 'Move to Trash',
                onConfirmed: list.working
                    ? null
                    : () => widget.onTrash(item.id),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// Moves the shown chat to Trash from a menu: the first press turns the item
/// red and leaves the menu open, the second moves it.
class TrashMenuItem extends StatefulWidget {
  const TrashMenuItem({super.key, required this.onConfirmed});
  final VoidCallback? onConfirmed;
  @override
  State<TrashMenuItem> createState() => _TrashMenuItemState();
}

class _TrashMenuItemState extends State<TrashMenuItem> {
  bool _armed = false;

  /// Runs while a second press may still belong to a double click.
  Timer? _settling;

  @override
  void dispose() {
    _settling?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return MenuItemButton(
      closeOnActivate: false,
      style: _armed
          ? MenuItemButton.styleFrom(
              foregroundColor: colors.onError,
              iconColor: colors.onError,
              backgroundColor: colors.error,
              overlayColor: colors.onError,
            )
          : null,
      leadingIcon: const Icon(Icons.delete_outline, size: 17),
      onPressed: widget.onConfirmed == null
          ? null
          : () {
              if (!_armed) {
                setState(() => _armed = true);
                _settling = Timer(confirmSettling, () {});
                // Said aloud, where the colour does not show.
                SemanticsService.sendAnnouncement(
                  View.of(context),
                  'Press again to move to Trash',
                  Directionality.of(context),
                );
              } else if (!_settling!.isActive) {
                MenuController.maybeOf(context)?.close();
                widget.onConfirmed!();
              }
            },
      child: const Text('Move to Trash'),
    );
  }
}
