// The shown page dims while a preview picture shows over it, in the tab
// search or a tab's hover card.
import 'dart:io';

import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/tab_pictures.dart';
import 'package:relay_flutter/tab_search.dart';
import 'package:relay_flutter/tab_search_box.dart';
import 'package:relay_flutter/workspace.dart';

import 'support/fake_page.dart';
import 'support/fixture.dart';

/// Relay on a desktop window showing Research, with Room layout loaded
/// behind it and giving a picture.
Future<(WorkspaceTab room, WorkspaceTab research)> _open(
  WidgetTester tester,
) async {
  final f = Fixture();
  await f.w.start();
  final room = await f.w.openApp(f.w.apps[1]);
  final research = await f.w.openApp(f.w.apps[2]);
  (room.page! as FakePage).picture = (
    jpeg: Uint8List.fromList([0]),
    password: false,
  );
  final folder = Directory.systemTemp.createTempSync('tab-pictures');
  addTearDown(() => folder.deleteSync(recursive: true));
  final pictures = (await tester.runAsync(
    () => TabPictures.open(f.w, folder),
  ))!;
  tester.view.physicalSize = const Size(1400, 800);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    RelayApp(
      workspace: f.w,
      saveDraft: (_) async {},
      tabSearch: TabSearch(f.w.api),
      tabPictures: pictures,
    ),
  );
  await tester.pumpAndSettle();
  return (room, research);
}

bool _dimmed(WorkspaceTab tab) => find
    .descendant(
      of: find.byKey(ValueKey('dim-${tab.id}')),
      matching: find.byType(ColoredBox),
    )
    .evaluate()
    .isNotEmpty;

void main() {
  testWidgets('the shown page dims while the tab search shows a preview', (
    tester,
  ) async {
    final (_, research) = await _open(tester);
    expect(_dimmed(research), isFalse);
    await tester.tap(find.byTooltip('Search tabs'));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.descendant(
        of: find.byType(TabSearchBox),
        matching: find.byType(TextField),
      ),
      'room',
    );
    await tester.pump(const Duration(milliseconds: 200));
    await tester.pump();
    expect(find.byType(TabPicture), findsOneWidget);
    expect(_dimmed(research), isTrue);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(find.byType(TabPicture), findsNothing);
    expect(_dimmed(research), isFalse);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('the shown page dims while a hover card shows a picture', (
    tester,
  ) async {
    final (_, research) = await _open(tester);
    final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
    await mouse.addPointer(location: const Offset(700, 700));
    addTearDown(mouse.removePointer);
    Future<void> rest(String title) async {
      await mouse.moveTo(tester.getCenter(find.text(title).first));
      await tester.pump(const Duration(milliseconds: 600));
      await tester.pump();
    }

    await rest('Research');
    expect(find.byType(TabPicture), findsNothing, reason: 'It is on screen.');
    expect(_dimmed(research), isFalse);
    await mouse.moveTo(const Offset(700, 700));
    await tester.pumpAndSettle();
    await rest('Room layout');
    expect(find.byType(TabPicture), findsOneWidget);
    expect(_dimmed(research), isTrue);
    await mouse.moveTo(const Offset(700, 700));
    await tester.pumpAndSettle();
    expect(_dimmed(research), isFalse);
    await tester.pumpWidget(const SizedBox());
  });
}
