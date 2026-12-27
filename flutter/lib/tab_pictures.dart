// Desktop only: pictures of tab pages, kept on this device so a tab without
// its page still shows what it looked like.
import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:material_ui/material_ui.dart';

import 'page_surface.dart';
import 'tab_files.dart';
import 'workspace.dart';

/// Keeps one JPEG per open tab ([TabFiles]), so a tab without its page
/// (unloaded, or restored at start) still shows what the page looked like.
/// A tab's picture is taken when the tab leaves the screen and just before
/// it unloads ([keep]), never on a timer or at quit, and not again within
/// five minutes at the same address. A take that yields no picture that may
/// be kept (a VPN tab, a page with a password field, a PDF, a failure)
/// leaves the tab with none. A tab's picture also goes when the tab switches
/// to a VPN. Create after the workspace; dispose before it.
class TabPictures {
  TabPictures._(this._w, this._files) {
    _lastShown = {..._w.shownTabs};
    _w.addListener(_changed);
  }

  static Future<TabPictures> open(Workspace w, Directory folder) async =>
      TabPictures._(
        w,
        await TabFiles.open(w, () => w.sessionTabIds, folder, 'jpg'),
      );

  static const _again = Duration(minutes: 5);
  final Workspace _w;
  final TabFiles _files;
  Directory get folder => _files.folder;
  final _taken = <String, ({String address, DateTime time})>{};
  final _taking = <String, Future<void>>{};
  late Set<WorkspaceTab> _lastShown;
  bool _disposed = false;
  final _showing = ValueNotifier(false);
  final _shown = <State<TabPicture>>{};

  /// Whether a [TabPicture] is on screen with a picture, or its box while
  /// one comes, so the pages behind it can step back.
  ValueListenable<bool> get showing => _showing;

  // A picture comes and goes while widgets build or unmount, when the pages
  // cannot rebuild, so [showing] changes just after.
  void _show(State<TabPicture> picture, bool on) {
    if (!(on ? _shown.add(picture) : _shown.remove(picture))) return;
    scheduleMicrotask(() {
      if (!_disposed) _showing.value = _shown.isNotEmpty;
    });
  }

  /// [tab]'s picture: its page as it is now while loaded, else the one kept.
  /// Null when there is none to show; the future may still give null.
  Future<Uint8List?>? picture(WorkspaceTab tab) {
    if (tab.loadedPage case final page?) {
      return page.preview().then<Uint8List?>(
        (p) => p?.jpeg,
        onError: (_) => null,
      );
    }
    return _files.has(tab.id) ? _files.read(tab.id) : null;
  }

  /// Takes [tab]'s picture before it unloads. Completes within about two
  /// seconds and never throws. A take already running for [tab] is shared.
  Future<void> keep(WorkspaceTab tab) => _take(tab);

  void _changed() {
    final shown = {..._w.shownTabs};
    for (final tab in _lastShown.difference(shown)) {
      if (_w.tabs.contains(tab)) unawaited(_take(tab));
    }
    _lastShown = shown;
    for (final tab in _w.tabs) {
      if (tab.vpn) _files.keep(tab.id, null);
    }
  }

  Future<void> _take(WorkspaceTab tab) =>
      _taking[tab.id] ??= _takeNow(tab).whenComplete(() {
        _taking.remove(tab.id);
      });

  Future<void> _takeNow(WorkspaceTab tab) async {
    final page = tab.loadedPage;
    if (page == null || tab.vpn) return;
    final address = page.url;
    final last = _taken[tab.id];
    if (last != null &&
        last.address == address &&
        DateTime.now().difference(last.time) < _again) {
      return;
    }
    PagePicture? shot;
    try {
      shot = await page.preview().timeout(const Duration(seconds: 2));
    } catch (_) {
      // No picture this time.
    }
    // The tab may have closed, unloaded or switched to a VPN meanwhile.
    if (_disposed || !_w.tabs.contains(tab) || tab.page != page || tab.vpn) {
      return;
    }
    _taken[tab.id] = (address: address, time: DateTime.now());
    await _files.keep(tab.id, shot == null || shot.password ? null : shot.jpeg);
  }

  void dispose() {
    _disposed = true;
    _w.removeListener(_changed);
  }
}

/// [tab]'s picture from [pictures], at its own size or smaller to fit the
/// room its parent gives, keeping the page's shape. A loaded tab's picture is
/// a live capture, asked once this widget has stayed 150 ms, so a highlight
/// passing over search results captures none. A grey 16:10 box, as large as
/// fits, while it comes; nothing when there is none or it cannot be decoded.
/// Counts in [TabPictures.showing] while it shows a picture or its box.
/// Removes its image from Flutter's cache on dispose.
class TabPicture extends StatefulWidget {
  const TabPicture(this.pictures, this.tab, {super.key});
  final TabPictures pictures;
  final WorkspaceTab tab;
  @override
  State<TabPicture> createState() => _TabPictureState();
}

class _TabPictureState extends State<TabPicture> {
  Timer? _wait;
  Future<Uint8List?>? _picture;
  bool _asked = false;
  ImageProvider? _image;

  @override
  void initState() {
    super.initState();
    if (widget.tab.loadedPage == null) {
      _ask();
    } else {
      widget.pictures._show(this, true);
      _wait = Timer(const Duration(milliseconds: 150), () => setState(_ask));
    }
  }

  void _ask() {
    _asked = true;
    final picture = _picture = widget.pictures.picture(widget.tab);
    widget.pictures._show(this, picture != null);
    picture?.then((bytes) {
      if (bytes == null && mounted) widget.pictures._show(this, false);
    });
  }

  @override
  void dispose() {
    widget.pictures._show(this, false);
    _wait?.cancel();
    unawaited(_image?.evict());
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final box = AspectRatio(
      aspectRatio: 16 / 10,
      child: DecoratedBox(
        decoration: BoxDecoration(
          color: Theme.of(context).colorScheme.surfaceContainerHighest,
          borderRadius: BorderRadius.circular(6),
        ),
      ),
    );
    if (!_asked) return box;
    return FutureBuilder(
      future: _picture,
      builder: (context, shot) => switch (shot.data) {
        final bytes? => ClipRRect(
          borderRadius: BorderRadius.circular(6),
          child: Image(
            image: _image ??= MemoryImage(bytes),
            fit: BoxFit.contain,
            frameBuilder: (_, image, frame, now) =>
                frame == null && !now ? box : image,
            errorBuilder: (_, _, _) => const SizedBox.shrink(),
          ),
        ),
        null
            when _picture == null ||
                shot.connectionState == ConnectionState.done =>
          const SizedBox.shrink(),
        null => box,
      },
    );
  }
}
