import 'package:flutter/foundation.dart';
import 'package:url_launcher/url_launcher.dart';

import 'page_surface.dart';

/// Opens [url], a link the user followed in chat or in an app's tab. On the
/// Mac and Windows an http or https address opens in a new Relay Browser tab
/// beside tab [openerId], through [inRelay]; any other link, and every link on
/// Android, opens in the device's own browser or mail app.
Future<void> openLink(Uri url, String openerId, OpenInNewTab? inRelay) async {
  final desktop =
      defaultTargetPlatform == TargetPlatform.macOS ||
      defaultTargetPlatform == TargetPlatform.windows;
  if (desktop && inRelay != null && ['http', 'https'].contains(url.scheme)) {
    inRelay(openerId, '$url', vpn: false, local: true, show: true);
    return;
  }
  await launchUrl(url, mode: LaunchMode.externalApplication);
}
