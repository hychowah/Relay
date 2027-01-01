import 'package:material_ui/material_ui.dart';

import 'chat_dock.dart';
import 'conversation_list.dart';
import 'toolbar_search.dart';
import 'workspace.dart';
import 'workspace_style.dart';

/// Android's back gesture (the only platform that sends one to the shell):
/// it first closes the open toolbar search, then the conversations over a
/// phone's chat, then that chat, then goes back in the shown page, a website or
/// a connected app, and with nothing to go back to leaves Relay as Android does.
class BackSwipe extends StatelessWidget {
  const BackSwipe(
    this.workspace,
    this.layout,
    this.search,
    this.conversations, {
    super.key,
    required this.child,
  });
  final Workspace workspace;
  final ChatLayout layout;
  final ToolbarSearch search;
  final ConversationList conversations;
  final Widget child;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: Listenable.merge([search, conversations]),
    builder: _scope,
  );

  Widget _scope(BuildContext context, Widget? _) {
    final searching = search.isOpen;
    final chat =
        MediaQuery.sizeOf(context).width < wideWorkspace &&
        (layout.open || layout.only);
    final page = workspace.active?.page?.canGoBack == true;
    return PopScope(
      canPop: !searching && !chat && !page,
      onPopInvokedWithResult: (popped, _) {
        if (popped) return;
        if (searching) {
          search.close();
        } else if (chat && conversations.isOpen) {
          conversations.close();
        } else if (chat) {
          layout.showPage(closeChat: true);
        } else {
          workspace.goBack();
        }
      },
      child: child,
    );
  }
}
