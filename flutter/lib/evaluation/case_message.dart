// Desktop only. Choosing the message that decided the matter of a test case.
import 'dart:async';

import 'package:material_ui/material_ui.dart';

import '../relay_api.dart';
import 'kept_fresh.dart';
import 'seen_case.dart';
import 'test_case_parts.dart';

/// The search for the message that decided the matter, among the user's own.
class ChooseMessage extends StatefulWidget {
  const ChooseMessage({
    super.key,
    required this.api,
    required this.seen,
    required this.busy,
    required this.notice,
    required this.onClose,
    required this.onChosen,
  });
  final RelayApi api;
  final SeenCase seen;
  final bool busy;
  final (String, String)? notice;
  final VoidCallback onClose;
  final void Function(String id) onChosen;
  @override
  State<ChooseMessage> createState() => _ChooseMessageState();
}

class _ChooseMessageState extends State<ChooseMessage> with KeptFresh {
  final words = TextEditingController();
  Timer? typing;
  List<Json>? found;

  @override
  void dispose() {
    typing?.cancel();
    words.dispose();
    super.dispose();
  }

  /// Read every few seconds too, since any of these can be forgotten.
  @override
  Future<VoidCallback> load() async {
    final asked = words.text.trim();
    final messages = await widget.api.decidingMessages(
      widget.seen.data['id'] as String,
      asked,
    );
    return () {
      if (asked == words.text.trim()) found = messages;
    };
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), found = this.found;
    final chosen = widget.seen.source, chat = widget.seen.data['chatId'];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const ScreenHead('Which message decided it?', focused: false),
        for (final line in [
          staleNotice(shown: found != null),
          if (widget.notice case (final strong, final text))
            Notice(Icons.sync_problem, strong, text),
        ])
          if (line != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(22, 0, 22, 10),
              child: line,
            ),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 22),
          child: TextField(
            controller: words,
            autofocus: true,
            decoration: const InputDecoration(
              prefixIcon: Icon(Icons.search),
              hintText: 'Search your messages from before the answer',
            ),
            onChanged: (_) {
              typing?.cancel();
              typing = Timer(const Duration(milliseconds: 300), read);
            },
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(22, 8, 22, 4),
          child: Text(
            found == null
                ? 'Reading…'
                : found.isEmpty
                ? 'No message of yours from before the answer fits.'
                : words.text.trim().isEmpty
                ? 'Your newest messages from before the answer'
                : 'Your messages from before the answer that fit best',
            style: theme.textTheme.bodySmall,
          ),
        ),
        Expanded(
          child: SingleChildScrollView(
            padding: const EdgeInsets.symmetric(horizontal: 12),
            child: Column(
              children: [
                for (final message in found ?? const <Json>[])
                  ListTile(
                    leading: const Icon(Icons.chat_bubble_outline),
                    title: Text(
                      '“${message['text']}”',
                      maxLines: 3,
                      overflow: TextOverflow.ellipsis,
                    ),
                    subtitle: Text(
                      '${shortTime(message['at'] as String)} · ${message['chatId'] == chat ? 'this chat' : 'another chat'}',
                    ),
                    trailing: message['id'] == chosen
                        ? StateChip(
                            Icons.check_circle,
                            'Now',
                            color: theme.colorScheme.primary,
                          )
                        : const Icon(Icons.chevron_right),
                    onTap: widget.busy
                        ? null
                        : () => message['id'] == chosen
                              ? widget.onClose()
                              : widget.onChosen(message['id'] as String),
                  ),
              ],
            ),
          ),
        ),
        const Divider(),
        Padding(
          padding: const EdgeInsets.fromLTRB(22, 10, 22, 12),
          child: Align(
            alignment: Alignment.centerRight,
            child: TextButton(
              onPressed: widget.onClose,
              child: const Text('Close'),
            ),
          ),
        ),
      ],
    );
  }
}
