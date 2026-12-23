import 'dart:async';
import 'dart:typed_data';

import 'package:material_ui/material_ui.dart';

import 'relay_api.dart';
import 'workspace.dart';

/// Takes small pictures of the pages on screen for a bug report, in the
/// user's recording and in the background alike: at the start, after the shown tab changes, when its page has loaded or failed
/// to, every few seconds while a Browser page is still loading
/// ([PageLoadTrace]), and after an error. They show how the screen came to be
/// as in the window's own picture, which is taken only at the end.
///
/// [BugRecorder.picture] keeps few of them. A page with a password field is
/// never pictured. Create one for the workspace's life.
class ReportPictures {
  ReportPictures(this._w) {
    _w.recorder.onEvent = _heard;
    _w.addListener(_awaitApps);
  }

  final Workspace _w;
  // A tab just shown needs a moment to draw, and events that come together
  // share one picture.
  static const _settle = Duration(seconds: 1);
  Timer? _timer;
  // The app pages whose loading is, or was, waited for.
  final _awaited = Expando<bool>();

  // An app's page notes no load of its own, and often opens after the tab
  // shows.
  void _awaitApps() {
    if (!_w.recorder.reproducing) return;
    for (final tab in _w.shownTabs) {
      final page = tab.page;
      if (page == null || tab.isBrowser || _awaited[page] == true) continue;
      _awaited[page] = true;
      page.ready.then((_) => _soon(), onError: (_) => _soon()).ignore();
    }
  }

  void _soon() => _timer ??= Timer(_settle, _take);

  void _heard(Json event) {
    switch (event) {
      case {'type': 'focus', 'phase': 'start'}:
        unawaited(_take());
      case {'type': 'focus', 'phase': 'changed'} ||
          {'type': 'error'} ||
          {
            'type': 'page',
            'kind': 'load waiting' || 'load finished' || 'load failed',
          }:
        _soon();
    }
  }

  Future<void> _take() async {
    _timer?.cancel();
    _timer = null;
    // Chat can cover the page, and a narrow window shows one pane only.
    if (!_w.pageShown) return;
    for (final tab in _w.splitShown ? [..._w.shownTabs] : [?_w.active]) {
      // Not only a loaded page: one that never finishes loading is the
      // picture a report most needs.
      final page = tab.page;
      if (page == null || !_w.recorder.reproducing) continue;
      final at = DateTime.now();
      final details = {'tab': tab.title, 'url': page.url};
      try {
        final shot = await page.preview().timeout(const Duration(seconds: 2));
        if (shot == null || shot.password) continue;
        _w.recorder.picture(tab.id, shot.jpeg, details, at: at);
      } catch (_) {
        // The recording goes on without this picture.
      }
    }
  }
}

/// A saved report's picture, loaded once shown; a tap gives it to [open].
class ReportPicture extends StatefulWidget {
  const ReportPicture({super.key, required this.load, required this.open});
  final Future<Uint8List> Function() load;
  final ValueChanged<Uint8List> open;
  @override
  State<ReportPicture> createState() => _ReportPictureState();
}

class _ReportPictureState extends State<ReportPicture> {
  late final _picture = widget.load();

  @override
  Widget build(BuildContext context) => FutureBuilder(
    future: _picture,
    builder: (context, shot) => switch (shot) {
      AsyncSnapshot(:final data?) => InkWell(
        onTap: () => widget.open(data),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxHeight: 360),
          child: Image.memory(data),
        ),
      ),
      AsyncSnapshot(hasError: true) => const Text('Picture unavailable.'),
      _ => const CircularProgressIndicator(),
    },
  );
}
