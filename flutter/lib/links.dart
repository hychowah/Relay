import 'package:flutter/foundation.dart';
import 'package:url_launcher/url_launcher.dart';

import 'browser_route.dart';
import 'page_surface.dart';

/// What a link in chat opens: a web or mail address as written, or, for an
/// absolute path such as `/home/you/cv.pdf`, that file's shared-file address;
/// null for anything else.
Uri? chatLink(String href) {
  final url = Uri.tryParse(href);
  if (url == null) return null;
  if (['http', 'https', 'mailto'].contains(url.scheme)) return url;
  return !url.hasScheme && !url.hasAuthority && url.path.startsWith('/')
      ? sharedFileAddress(url.pathSegments.join('/'))
      : null;
}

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
