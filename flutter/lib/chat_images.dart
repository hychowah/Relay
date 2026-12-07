import 'package:material_ui/material_ui.dart';

/// An image in the chat, loaded from Relay: a screenshot the user attached,
/// or an image the agent copied from a page. When it cannot load, or has no
/// [url], a short note with [label] shows in its place. With [onSave], a Save
/// button sits below it.
class ChatImage extends StatelessWidget {
  const ChatImage(
    this.url,
    this.label, {
    super.key,
    this.fromUser = false,
    this.onSave,
  });
  final Uri? url;
  final String label;

  /// On the user's side of the chat, as their own message is.
  final bool fromUser;
  final VoidCallback? onSave;

  @override
  Widget build(BuildContext context) {
    final note = Text(
      label,
      style: TextStyle(
        fontSize: 12,
        color: Theme.of(context).colorScheme.onSurfaceVariant,
      ),
    );
    return Padding(
      padding: EdgeInsets.only(
        left: fromUser ? 22 : 0,
        right: fromUser ? 0 : 22,
        bottom: 6,
      ),
      child: Column(
        crossAxisAlignment: fromUser
            ? CrossAxisAlignment.end
            : CrossAxisAlignment.start,
        children: [
          ConstrainedBox(
            constraints: const BoxConstraints(maxHeight: 220),
            child: ClipRRect(
              borderRadius: BorderRadius.circular(10),
              child: url == null
                  ? note
                  : Image.network(
                      '$url',
                      semanticLabel: label,
                      errorBuilder: (_, _, _) => note,
                    ),
            ),
          ),
          if (onSave != null)
            TextButton.icon(
              onPressed: onSave,
              icon: const Icon(Icons.download, size: 16),
              label: const Text('Save'),
            ),
        ],
      ),
    );
  }
}
