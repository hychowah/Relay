import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';

import 'page_surface.dart';

String? _script;

/// Draws [cue] in the page in [controller] with assets/page_cue.js, or takes
/// the cue there away. A page that cannot show it goes without.
Future<void> drawPageCue(
  WebViewController controller,
  PageCue? cue,
  BrowserSurface page,
) async {
  try {
    _script ??= await rootBundle.loadString('assets/page_cue.js');
    if (page.capturing && cue != null) return;
    final step = cue?.step;
    final data = cue == null
        ? null
        : {
            'now': cue.now.name,
            'step': step == null
                ? null
                : {'action': step.action.name, 'targets': step.targets},
            'lasts': cueLasts.inMilliseconds,
          };
    await controller.runJavaScript(
      '($_script)(${jsonEncode(data)}, ${page.capturing})',
    );
  } catch (_) {
    // Between two pages, or closed.
  }
}
