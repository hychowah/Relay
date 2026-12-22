import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/main.dart';

import 'support/fixture.dart';

void main() {
  testWidgets('a slow app clears its timeout when the page is ready', (
    tester,
  ) async {
    final f = Fixture();
    await f.w.start();
    await tester.pumpWidget(RelayApp(workspace: f.w, saveDraft: (_) async {}));
    final ready = f.holdPages = Completer<void>();
    final opening = expectLater(
      f.w.openApp(f.w.apps[1]),
      throwsA(isA<TimeoutException>()),
    );
    await tester.pump();
    await tester.pump(const Duration(seconds: 21));
    await opening;
    await tester.pump();
    expect(find.text('App servers'), findsOneWidget);

    ready.complete();
    await tester.pumpAndSettle();
    expect(find.text('View Room layout'), findsOneWidget);
    expect(find.textContaining('TimeoutException'), findsNothing);
    expect(find.text('App servers'), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a late page cannot clear a failed retry in the same tab', (
    tester,
  ) async {
    final f = Fixture();
    addTearDown(f.w.dispose);
    await f.w.start();
    final ready = f.holdPages = Completer<void>();
    final app = f.w.apps[1];
    final opening = expectLater(
      f.w.openApp(app),
      throwsA(isA<TimeoutException>()),
    );
    await tester.pump();
    await tester.pump(const Duration(seconds: 21));
    await opening;

    f.appDown = true;
    await expectLater(f.w.openApp(app), throwsA(anything));
    ready.complete();
    await tester.pump();
    expect(f.w.active!.error, 'App is down.');
  });

  test('the shown tab that failed to load loads again once Relay answers '
      'after failed polls', () async {
    final f = Fixture()..current = 'c';
    addTearDown(f.w.dispose);
    await f.w.start();
    f
      ..appDown = true
      ..failSnapshot = true;
    await expectLater(f.w.openApp(f.w.apps[1]), throwsA(anything));
    final room = f.w.active!;
    await f.w.refresh();
    f.appDown = false;
    await f.w.refresh();
    expect(room.reloading, isNull);
    f.failSnapshot = false;
    await f.w.refresh();
    await room.reloading;
    expect((room.page != null, room.error), (true, null));
  });
}
