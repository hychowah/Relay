import 'package:relay_flutter/page_surface.dart';
import 'package:relay_flutter/workspace.dart';

import 'fake_page.dart';

/// A Browser tab with a loaded page at [url] titled [title].
WorkspaceTab browserTab(
  String id,
  String title,
  String url, {
  bool vpn = false,
}) {
  final tab = WorkspaceTab(id: id, appId: 'browser', isBrowser: true, vpn: vpn);
  tab.page = FakePage(
    PageSpec(
      id: id,
      appId: 'browser',
      name: title,
      sessionId: 'session',
      relayOrigin: Uri.parse('http://localhost:3250'),
    ),
    (_) {},
  )..url = url;
  return tab;
}
