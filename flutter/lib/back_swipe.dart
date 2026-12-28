import 'package:material_ui/material_ui.dart';

import 'chat_dock.dart';
import 'toolbar_search.dart';
import 'workspace.dart';
import 'workspace_style.dart';

/// Android's back gesture (the only platform that sends one to the shell):
/// it first closes the open toolbar search, then a phone's chat sheet, then
/// goes back in the shown Browser page, and with nothing to go back to leaves
/// the app as Android does.
class BackSwipe extends StatelessWidget {
  const BackSwipe(
    this.workspace,
    this.layout,
    this.search, {
    super.key,
    required this.child,
  });
  final Workspace workspace;
  final ChatLayout layout;
  final ToolbarSearch search;
  final Widget child;

  @override
  Widget build(BuildContext context) =>
      ListenableBuilder(listenable: search, builder: _scope);

  Widget _scope(BuildContext context, Widget? _) {
    final searching = search.isOpen;
    final chat =
        MediaQuery.sizeOf(context).width < wideWorkspace &&
        (layout.open || layout.only);
    final shown = workspace.active?.page;
    final page = shown?.browser != null && shown!.canGoBack;
    return PopScope(
      canPop: !searching && !chat && !page,
      onPopInvokedWithResult: (popped, _) {
        if (popped) return;
        if (searching) {
          search.close();
        } else if (chat) {
          layout.showPage(closeChat: true);
        } else {
          workspace.browserAction('back');
        }
      },
      child: child,
    );
  }
}
