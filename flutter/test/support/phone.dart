import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/phone_bar_hiding.dart';
import 'package:relay_flutter/tab_search.dart';

import 'fixture.dart';

void phone(WidgetTester tester) {
  tester.view.physicalSize = const Size(390, 844);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
}

/// A phone showing [Fixture]'s workspace, with the tab search when
/// [search].
Future<Fixture> shown(WidgetTester tester, {bool search = false}) async {
  final f = Fixture();
  await f.w.start();
  phone(tester);
  await tester.pumpWidget(
    RelayApp(
      workspace: f.w,
      initialChatOpen: false,
      saveDraft: (_) async {},
      tabSearch: search
          ? TabSearch(f.w.api, pause: const Duration(days: 1))
          : null,
      phoneBar: PhoneBarHiding(),
    ),
  );
  await tester.pumpAndSettle();
  return f;
}
