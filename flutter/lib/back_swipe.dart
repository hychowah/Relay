import 'package:material_ui/material_ui.dart';

import 'chat_dock.dart';
import 'workspace.dart';
import 'workspace_style.dart';

/// Android's back gesture (the only platform that sends one to the shell):
/// it first closes a phone's chat sheet, then goes back in the shown Browser
/// page, and with nothing to go back to leaves the app as Android does.
class BackSwipe extends StatelessWidget {
  const BackSwipe(
    this.workspace,
    this.layout, {
    super.key,
    required this.child,
  });
  final Workspace workspace;
  final ChatLayout layout;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final chat =
        MediaQuery.sizeOf(context).width < wideWorkspace &&
        (layout.open || layout.only);
    final page = workspace.active?.page?.browser?.canGoBack == true;
    return PopScope(
      canPop: !chat && !page,
      onPopInvokedWithResult: (popped, _) {
        if (popped) return;
        if (chat) {
          layout.showPage(closeChat: true);
        } else {
          workspace.browserAction('back');
        }
      },
      child: child,
    );
  }
}
