import 'dart:typed_data';

import 'relay_api.dart';

/// What a tab without its page keeps, to show itself and load the page again:
/// a Browser tab's [url], or an app tab's saved report [source] or saved
/// [view] intent.
class UnloadedPage {
  const UnloadedPage({
    required this.title,
    this.url,
    this.icon,
    this.source,
    this.view,
  });
  final String title;
  final String? url;
  final Uint8List? icon;
  final Json? source, view;
}
