// Desktop only: the card shown while the pointer rests on a tab.
import 'dart:math';

import 'package:material_ui/material_ui.dart';

import 'page_surface.dart';
import 'tab_memory.dart';
import 'tab_pictures.dart';
import 'workspace.dart';

/// A tab's title, a picture of its page of up to half the window each way,
/// and the memory it uses, read once when the card opens. A tab on screen
/// [shown] needs no picture; an unloaded tab shows the picture kept of it,
/// and no memory.
class TabPreview extends StatefulWidget {
  const TabPreview({
    super.key,
    required this.tab,
    required this.shown,
    required this.pictures,
    this.read,
  });
  final WorkspaceTab tab;
  final TabPictures pictures;
  final bool shown;

  /// Reads the memory of every loaded tab; null where page memory cannot be
  /// read.
  final Future<MemoryReading> Function()? read;

  @override
  State<TabPreview> createState() => _TabPreviewState();
}

class _TabPreviewState extends State<TabPreview> {
  late final PageSurface? page = widget.tab.loadedPage;
  late final Future<MemoryReading?> memory = switch ((page, widget.read)) {
    (_?, final read?) => read().then<MemoryReading?>(
      (r) => r,
      onError: (_) => null,
    ),
    _ => Future.value(),
  };

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final small = TextStyle(fontSize: 11, color: colors.onSurfaceVariant);
    final window = MediaQuery.sizeOf(context);
    return ConstrainedBox(
      constraints: BoxConstraints(
        minWidth: 240,
        maxWidth: widget.shown ? 240 : max(240, window.width / 2),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        spacing: 6,
        children: [
          Text(
            widget.tab.title,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              fontSize: 12,
              fontWeight: FontWeight.w600,
              color: colors.onSurface,
            ),
          ),
          if (!widget.shown)
            ConstrainedBox(
              constraints: BoxConstraints(maxHeight: window.height / 2),
              child: TabPicture(widget.pictures, widget.tab),
            ),
          if (widget.tab.unloaded != null)
            Text(
              widget.tab.reloading != null
                  ? 'Loading…'
                  : widget.tab.reloadFailed
                  ? '${widget.tab.error}\n$reloadRetryHint'
                  : 'Not loaded, to save memory; click to load it.',
              maxLines: 4,
              overflow: TextOverflow.ellipsis,
              style: small,
            )
          else if (page != null)
            FutureBuilder(
              future: memory,
              builder: (context, reading) => switch (reading.data) {
                final r? when r.pages.containsKey(page) => Text(
                  'Memory ${memoryText(r.pages[page]!.bytes)} · all pages '
                  '${memoryText(memoryOf(r.pages.values))} · Relay ${memoryText(r.app)}',
                  style: small,
                ),
                _ => const SizedBox.shrink(),
              },
            ),
        ],
      ),
    );
  }
}
