import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/new_tab_page.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/tab_icon.dart';
import 'package:relay_flutter/workspace.dart';

import 'support/fixture.dart';

// A 1-pixel PNG.
final _png = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
);
const _pngStart = [0x89, 0x50, 0x4e, 0x47];

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('an app\'s tabs, restored ones too, show the icon the service reads '
      'for it, until the app has none or a bad one', () async {
    // The icon this device kept for the restored tab from an earlier run.
    final kept = Uint8List.fromList([9]);
    final f = Fixture(
      keptIcon: (id) => id == 'room' ? kept : null,
      session: {
        'active': 0,
        'tabs': [
          {'id': 'page', 'appId': 'browser', 'url': 'https://example.com/'},
          {'id': 'room', 'appId': 'room-layout'},
        ],
      },
    );
    f.appIcons = {'room-layout': _png, 'research': _png};
    addTearDown(f.w.dispose);
    await f.w.start();
    final room = f.w.tabs.firstWhere((tab) => tab.id == 'room');
    expect(room.unloaded, isNotNull);

    // Read again as each app list read does; the latest read stands.
    await f.w.appIcons.follow(f.w.apps);
    final icon = f.w.appIcons.of('room-layout');
    expect(icon?.take(4), _pngStart);
    expect(room.icon, same(icon), reason: 'Shown before the tab loads.');
    expect(
      f.w.appIcons.of('research'),
      isNull,
      reason: 'A v1 app is not asked.',
    );
    expect(f.w.tabs.first.icon, isNull, reason: 'The Browser has none.');

    // An unchanged icon is kept as it was, as is one the service cannot read
    // now.
    await f.w.appIcons.follow(f.w.apps);
    expect(f.w.appIcons.of('room-layout'), same(icon));
    f.iconsDown = true;
    await f.w.appIcons.follow(f.w.apps);
    expect(f.w.appIcons.of('room-layout'), same(icon));

    f.iconsDown = false;
    f.appIcons = {'room-layout': utf8.encode('<!doctype html>Not found')};
    await f.w.appIcons.follow(f.w.apps);
    expect(
      f.w.appIcons.of('room-layout'),
      isNull,
      reason: 'It does not decode.',
    );
    expect(room.icon, isNull, reason: 'Nor the icon kept from before.');

    // Without an answer, as while the app is still starting, the kept icon
    // stands in, until the service says the app has none.
    f.iconsDown = true;
    await f.w.appIcons.follow(f.w.apps);
    expect(room.icon, same(kept));
    f
      ..iconsDown = false
      ..appIcons = {};
    await f.w.appIcons.follow(f.w.apps);
    expect(room.icon, isNull);
  });

  testWidgets('an app\'s icon shows untinted on its tab and in the new tab '
      'page; the grid stands in without one', (tester) async {
    final room = WorkspaceApp.fromJson({'id': 'room', 'name': 'Room'});
    final other = WorkspaceApp.fromJson({'id': 'other', 'name': 'Other'});
    await tester.pumpWidget(
      MaterialApp(
        home: Material(
          child: Column(
            children: [
              Row(
                children: [
                  TabIcon(
                    WorkspaceTab(appId: 'room')..appIcon = _png,
                    size: 15,
                  ),
                  TabIcon(WorkspaceTab(appId: 'other'), size: 15),
                ],
              ),
              Expanded(
                child: NewTabPage(
                  apps: [room, other],
                  appIcon: (id) => id == 'room' ? _png : null,
                  onChoose: (_) async {},
                  onShow: () async {},
                  devices: () async => [],
                  onOpenDevice: (_) async {},
                ),
              ),
            ],
          ),
        ),
      ),
    );
    expect(find.byType(Image), findsNWidgets(2));
    expect(find.byIcon(Icons.grid_view_rounded), findsNWidgets(2));
  });
}
