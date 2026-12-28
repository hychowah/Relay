import 'dart:convert';

import 'package:flutter/widgets.dart';

import 'pages/pages.dart';
import 'workspace.dart';

extension AgentScreen on Workspace {
  /// The active pane of the shared view, never a cached picture. A window
  /// or page change during the native snapshot invalidates its pixels.
  Future<String> agentScreen(String appId, String viewToken) async {
    // A command can start and fail during a snapshot without changing the token.
    final atStart = presentations;
    final tab = screenPage;
    final page = tab?.loadedPage;
    void checkView() {
      if (WidgetsBinding.instance.lifecycleState != AppLifecycleState.resumed ||
          tab == null ||
          tab != screenPage ||
          presentations != atStart ||
          tab.appId != appId ||
          tab.token != viewToken ||
          tab.loadedPage != page ||
          tab.error != null ||
          tab.reloading != null ||
          page == null) {
        throw StateError('The shared view changed or is no longer visible.');
      }
    }

    Future<void> checkPage() async {
      checkView();
      if (!await page!.screenAllowed()) {
        throw StateError(
          'The page has a password field or could not be checked.',
        );
      }
      checkView();
    }

    try {
      await checkPage();
      final browser = page!.browser;
      final pixels = browser == null
          ? await page.snapshot()
          : await browser.withoutAgent(() {
              checkView();
              return page.snapshot();
            });
      await checkPage();
      final image = await modelPng(pixels);
      checkView();
      return base64Encode(image.png);
    } on StateError {
      rethrow;
    } catch (_) {
      throw StateError('The shared view could not be captured.');
    }
  }
}
