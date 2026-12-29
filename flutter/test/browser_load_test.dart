import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/pages/browser_load.dart';

void main() {
  const a = 'https://example.test/a';
  const b = 'https://example.test/b';
  const moved = 'https://example.test/chat';
  const blank = 'about:blank';
  late BrowserLoad load;
  setUp(() => load = BrowserLoad());

  Future<Object?> noProbe() async => fail('unexpected deadline probe');

  Future<void> release(WidgetTester tester) async {
    final request = load.request(a, before: blank, restoring: true);
    load.started(a);
    final result = request.wait(
      () async => {
        'address': a,
        'state': 'interactive',
        'title': 'Chat',
        'timeOrigin': 10,
      },
    );
    await tester.pump(const Duration(seconds: 30));
    expect(await result, 'Chat');
    expect(load.released, isTrue);
    expect(load.takeRestore(), isFalse);
  }

  test(
    'without a release any finish settles the request, with or without a start',
    () async {
      for (final start in [true, false]) {
        final request = load.request(b, before: a, agent: true);
        if (start) load.started(b);
        final ticket = load.finishing('unrelated');
        expect(ticket.accepts(blank, null), isTrue);
        ticket.complete();
        expect(await request.wait(noProbe), isNull);
      }
    },
  );

  testWidgets(
    'retiring the first read leaves a concurrent replacement finish valid',
    (tester) async {
      await release(tester);
      final request = load.request(b, before: a, agent: true);
      final old = load.finishing(a);
      expect(old.accepts(a, 10), isTrue);
      final replacement = load.finishing(b);
      old.complete();
      expect(replacement.accepts(b, 20), isTrue);
      replacement.complete();
      expect(await request.wait(noProbe), isNull);
    },
  );

  testWidgets('a late failure of the first page cannot end a native link', (
    tester,
  ) async {
    await release(tester);
    load.started(b);
    expect(load.fail(StateError('old failure'), url: a), isFalse);
    expect(load.finishing(a).accepts(a, 10), isFalse);
    final finish = load.finishing(b);
    expect(finish.accepts(b, 20), isTrue);
    finish.complete();
    expect(load.released, isFalse);
  });

  testWidgets(
    'a failed native link leaves the original document able to finish',
    (tester) async {
      await release(tester);
      load.started(b);
      expect(load.fail(StateError('link failed'), url: b), isTrue);
      final old = load.finishing(a);
      expect(old.accepts(a, 10), isTrue);
      old.complete();
      expect(load.released, isFalse);
    },
  );

  testWidgets(
    'a keep cannot claim a newer wait or discard the displayed finish',
    (tester) async {
      await release(tester);
      load.request(b, before: a);
      final first = load.keep();
      final next = load.request(moved, before: a);
      expect(first(), isFalse);
      expect(load.kept, isFalse);
      expect(load.keep()(), isTrue);
      expect(load.kept, isTrue);
      expect(await next.wait(noProbe), isNull);
      final ticket = load.finishing(a);
      expect(ticket.accepts(a, 10), isTrue);
      ticket.complete();
      expect(load.released, isFalse);
    },
  );

  testWidgets(
    'a held read failure and an old native failure cannot fail the next request',
    (tester) async {
      await release(tester);
      load.addressChanged(moved);
      final held = load.finishing(moved);
      final request = load.request(b, before: moved, agent: true);
      final result = request.wait(noProbe);
      expect(load.fail(StateError('old'), url: moved), isFalse);
      load.started(b);
      expect(held.fail(StateError('late')), isFalse);
      expect(load.fail(StateError('old'), url: a), isFalse);
      final failure = expectLater(result, throwsStateError);
      expect(load.fail(StateError('new'), url: b), isTrue);
      await failure;
    },
  );

  testWidgets(
    'a provisional start cannot give a same-address reload the old document',
    (tester) async {
      await release(tester);
      final request = load.request(a, before: a, agent: true);
      load.started(a);
      expect(load.finishing(a).accepts(a, 10), isFalse);
      final fresh = load.finishing(a);
      expect(fresh.accepts(a, 20), isTrue);
      fresh.complete();
      expect(await request.wait(noProbe), isNull);
    },
  );

  testWidgets(
    'a different document can finish without a start during a release',
    (tester) async {
      await release(tester);
      final request = load.request(b, before: a, agent: true);
      final ticket = load.finishing(b);
      expect(ticket.accepts(b, 20), isTrue);
      ticket.complete();
      expect(await request.wait(noProbe), isNull);
    },
  );

  for (final failed in [false, true]) {
    testWidgets(
      'the real result during a deadline probe wins (failed: $failed)',
      (tester) async {
        final request = load.request(a, before: blank);
        load.started(a);
        final probe = Completer<Object?>();
        final wait = request.wait(() => probe.future);
        final check = expectLater(wait, failed ? throwsStateError : completes);
        await tester.pump(const Duration(seconds: 30));
        if (failed) {
          load.fail(StateError('failed'));
        } else {
          final ticket = load.finishing(a);
          expect(ticket.accepts(a, 10), isTrue);
          ticket.complete();
        }
        probe.complete({'address': a, 'state': 'interactive'});
        await check;
        expect(load.released, isFalse);
      },
    );
  }

  testWidgets(
    'a read from before the release cannot return after the replacement finished',
    (tester) async {
      final request = load.request(a, before: blank);
      load.started(a);
      final wait = request.wait(
        () async => {'address': a, 'state': 'interactive'},
      );
      final held = load.finishing(a);
      await tester.pump(const Duration(seconds: 30));
      await wait;
      final next = load.request(b, before: a);
      load.started(b);
      final finish = load.finishing(b);
      expect(finish.accepts(b, null), isTrue);
      finish.complete();
      await next.wait(noProbe);
      final last = load.request(moved, before: b);
      expect(held.accepts(a, null), isFalse);
      expect(held.fail(StateError('too late')), isFalse);
      load.close();
      await last.wait(noProbe);
    },
  );

  for (final keep in [true, false]) {
    testWidgets(
      'a provisional start can leave the first document on screen (keep: $keep)',
      (tester) async {
        await release(tester);
        final request = load.request(b, before: a);
        final result = request.wait(noProbe);
        load.started(b);
        if (keep) {
          expect(load.keep()(), isTrue);
          await result;
        } else {
          final check = expectLater(result, throwsStateError);
          load.cancel(StateError('cancelled'));
          await check;
        }
        final old = load.finishing(a);
        expect(old.accepts(a, 10), isTrue);
        old.complete();
        expect(load.released, isFalse);
      },
    );
  }

  for (final target in [a, b]) {
    testWidgets(
      'without timing evidence a shared address can finish ($target)',
      (tester) async {
        await release(tester);
        final request = load.request(target, before: a, agent: true);
        load.addressChanged(target);
        load.started(target);
        final finish = load.finishing(target);
        expect(finish.accepts(target, null), isTrue);
        finish.complete();
        await request.wait(noProbe);
      },
    );
  }

  testWidgets(
    'a failure after accepting a replacement read belongs to that replacement',
    (tester) async {
      await release(tester);
      final request = load.request(b, before: a);
      final failure = expectLater(request.wait(noProbe), throwsStateError);
      final finish = load.finishing(b);
      expect(finish.accepts(b, 20), isTrue);
      expect(finish.fail(StateError('back lookup')), isTrue);
      await failure;
    },
  );

  test('a finish read timeout propagates without a deadline probe', () async {
    final request = load.request(a, before: blank);
    load.started(a);
    final error = TimeoutException('read');
    var probed = false;
    final result = request.wait(() async => probed = true);
    load.finishing(a).fail(error);
    await expectLater(result, throwsA(same(error)));
    expect(probed, isFalse);
  });

  testWidgets(
    'closing the tab invalidates an unfinished read and ends the wait',
    (tester) async {
      await release(tester);
      final request = load.request(b, before: a, agent: true);
      final finish = load.finishing(a);
      load.close();
      expect(finish.current, isFalse);
      expect(await request.wait(noProbe), isNull);
    },
  );
}
