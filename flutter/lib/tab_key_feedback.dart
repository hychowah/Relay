// Desktop only. How number shortcuts look: the notice of what a press does
// and the number on its tab.
import 'package:flutter/foundation.dart';
import 'package:flutter/scheduler.dart';
import 'package:material_ui/material_ui.dart';

import 'tab_keys.dart';

String _key(int number) =>
    defaultTargetPlatform == TargetPlatform.macOS ? '⌘$number' : 'Ctrl+$number';

/// One card for a press that would change the shown tab's number: the ring that
/// fills while the key is held, then what the press did. It leaves by itself and draws
/// nothing between presses. Its parent rebuilds it when [keys] changes.
class TabKeyNotice extends StatefulWidget {
  const TabKeyNotice(this.keys, {super.key});
  final TabKeys keys;

  /// How long an outcome shows.
  static const lifetime = Duration(milliseconds: 2400);

  @override
  State<TabKeyNotice> createState() => _TabKeyNoticeState();
}

class _TabKeyNoticeState extends State<TabKeyNotice>
    with SingleTickerProviderStateMixin {
  // What shows follows from the clocks in [TabKeys], so a rebuilt card never
  // replays. The ticker only asks for frames while something still changes.
  late final Ticker _ticker = createTicker((_) => setState(_tick));

  void _tick() {
    final hold = widget.keys.holdFeedback;
    final outcome = widget.keys.outcome;
    final running =
        (hold != null && hold.clock.elapsed < TabKeys.holdDuration) ||
        (outcome != null && outcome.clock.elapsed < TabKeyNotice.lifetime);
    if (running && !_ticker.isActive) {
      _ticker.start();
    } else if (!running && _ticker.isActive) {
      _ticker.stop();
    }
  }

  @override
  void initState() {
    super.initState();
    _tick();
  }

  @override
  void didUpdateWidget(TabKeyNotice old) {
    super.didUpdateWidget(old);
    _tick();
  }

  @override
  void dispose() {
    _ticker.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    if (widget.keys.holdFeedback case final hold?) {
      final progress =
          (hold.clock.elapsedMicroseconds / TabKeys.holdDuration.inMicroseconds)
              .clamp(0.0, 1.0);
      // Quick taps should not flash a hold indicator.
      if (progress >= .15) {
        final action = hold.unbind ? 'unbind' : 'lock';
        final label = progress >= 1 ? 'Release to $action' : 'Hold to $action';
        return _card(
          semantics: '$label shortcut ${hold.number}',
          frame: colors.onSurfaceVariant,
          mark: Stack(
            fit: StackFit.expand,
            children: [
              CircularProgressIndicator(
                value: progress,
                strokeWidth: 4,
                strokeCap: StrokeCap.round,
                backgroundColor: colors.outlineVariant,
                color: colors.primary,
              ),
              _digit(hold.number, colors.onSurface),
            ],
          ),
          title: label,
        );
      }
    }
    final outcome = widget.keys.outcome;
    if (outcome == null || outcome.clock.elapsed >= TabKeyNotice.lifetime) {
      return const SizedBox.shrink();
    }
    final key = _key(outcome.number);
    final replaced = switch (outcome.replaced) {
      final number? => 'Replaces ${_key(number)}. ',
      null => '',
    };
    final (icon, tone, title, hint) = switch (outcome.result) {
      TabKeyResult.bound => (
        Icons.check,
        colors.primary,
        '$key bound to ${outcome.title}',
        '${replaced}Press again to unbind, hold to lock',
      ),
      TabKeyResult.locked => (
        Icons.lock,
        colors.primary,
        '$key locked to ${outcome.title}',
        '${replaced}Hold again to unbind',
      ),
      TabKeyResult.unbound => (
        Icons.link_off,
        colors.onSurfaceVariant,
        '$key unbound from ${outcome.title}',
        'Press again to bind it back',
      ),
      TabKeyResult.refused => (
        Icons.lock,
        colors.error,
        'Still locked to $key',
        'Hold $key to unbind this tab',
      ),
    };
    final solid = switch (outcome.result) {
      TabKeyResult.bound || TabKeyResult.locked => true,
      TabKeyResult.unbound || TabKeyResult.refused => false,
    };
    final still = MediaQuery.disableAnimationsOf(context);
    double part(Duration from, int ms) =>
        ((outcome.clock.elapsed - from).inMicroseconds / (ms * 1000)).clamp(
          0.0,
          1.0,
        );
    final landed = Curves.easeOutCubic.transform(part(Duration.zero, 220));
    final leaving = part(
      TabKeyNotice.lifetime - const Duration(milliseconds: 300),
      300,
    );
    return Opacity(
      opacity: still ? 1 : 1 - leaving,
      child: _card(
        semantics: '$title. $hint',
        live: true,
        frame: tone,
        mark: Transform.scale(
          scale: still ? 1 : 1.3 - .3 * landed,
          child: Stack(
            fit: StackFit.expand,
            clipBehavior: Clip.none,
            children: [
              DecoratedBox(
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  color: solid ? tone : null,
                  border: Border.all(color: tone, width: 2),
                ),
                child: _digit(outcome.number, solid ? colors.onPrimary : tone),
              ),
              Positioned(
                right: -5,
                bottom: -5,
                child: DecoratedBox(
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    color: colors.surface,
                    border: Border.all(color: tone, width: 1.5),
                  ),
                  child: Padding(
                    padding: const EdgeInsets.all(3),
                    child: Icon(icon, size: 13, color: tone),
                  ),
                ),
              ),
            ],
          ),
        ),
        title: title,
        hint: hint,
      ),
    );
  }

  Widget _digit(int number, Color color) => Center(
    child: Text(
      '$number',
      style: TextStyle(
        fontSize: 20,
        height: 1,
        fontWeight: FontWeight.w700,
        color: color,
      ),
    ),
  );

  Widget _card({
    required String semantics,
    required Color frame,
    required Widget mark,
    required String title,
    String? hint,
    bool live = false,
  }) {
    final colors = Theme.of(context).colorScheme;
    return IgnorePointer(
      child: Semantics(
        label: semantics,
        liveRegion: live,
        excludeSemantics: true,
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 460),
          child: Material(
            elevation: 8,
            color: colors.surface,
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(16),
              side: BorderSide(color: frame, width: 1.5),
            ),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(14, 12, 20, 12),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  SizedBox.square(dimension: 42, child: mark),
                  const SizedBox(width: 16),
                  Flexible(
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          title,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 15,
                            fontWeight: FontWeight.w600,
                            color: colors.onSurface,
                          ),
                        ),
                        if (hint != null)
                          Padding(
                            padding: const EdgeInsets.only(top: 3),
                            child: Text(
                              hint,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontSize: 12.5,
                                color: colors.onSurfaceVariant,
                              ),
                            ),
                          ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// The number on its tab, framed, and solid with a lock when [locked]. Build
/// it without a [number] too: it animates each change, but not its first look.
class TabNumberBadge extends StatelessWidget {
  const TabNumberBadge(this.number, {super.key, this.locked = false});
  final int? number;
  final bool locked;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final ink = locked ? colors.onPrimary : colors.primary;
    return AnimatedSwitcher(
      duration: MediaQuery.disableAnimationsOf(context)
          ? Duration.zero
          : const Duration(milliseconds: 350),
      switchInCurve: Curves.easeOutBack,
      switchOutCurve: Curves.easeIn,
      transitionBuilder: (child, scale) =>
          ScaleTransition(scale: scale, child: child),
      child: number == null
          ? const SizedBox.shrink()
          : Padding(
              key: ValueKey((number, locked)),
              padding: const EdgeInsets.only(left: 4),
              child: DecoratedBox(
                decoration: BoxDecoration(
                  color: locked ? colors.primary : colors.primaryContainer,
                  borderRadius: BorderRadius.circular(5),
                  border: Border.all(color: colors.primary, width: 1.2),
                ),
                child: Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 3,
                    vertical: 2,
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      if (locked)
                        Padding(
                          padding: const EdgeInsets.only(right: 1),
                          child: Icon(
                            Icons.lock,
                            size: 9,
                            color: ink,
                            semanticLabel: 'Locked shortcut',
                          ),
                        ),
                      Text(
                        '$number',
                        semanticsLabel: 'Key $number',
                        style: TextStyle(
                          fontSize: 11,
                          height: 1.1,
                          fontWeight: FontWeight.w700,
                          color: ink,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
    );
  }
}
