import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/tab_icons.dart';

import 'support/fake_page.dart';
import 'support/file_holds.dart';
import 'support/fixture.dart';

/// A new folder holding [kept] icons by tab id, deleted after the test.
Directory folder([Map<String, int> kept = const {}]) {
  final folder = Directory.systemTemp.createTempSync('tab-icons');
  addTearDown(() => folder.deleteSync(recursive: true));
  for (final MapEntry(key: id, value: byte) in kept.entries) {
    File('${folder.path}/$id.png').writeAsBytesSync([byte]);
  }
  return folder;
}

File file(TabIcons icons, String id) => File('${icons.folder.path}/$id.png');

void main() {
  test(
    'a loaded tab\'s file follows its icon and goes when the tab closes',
    () async {
      final f = Fixture();
      addTearDown(f.w.dispose);
      await f.w.start();
      final icons = await TabIcons.open(f.w, folder());
      final tab = await f.w.openApp(f.w.apps[0]);
      final page = tab.page as FakePage;
      void show(List<int>? icon) {
        page.icon = icon == null ? null : Uint8List.fromList(icon);
        f.w.changed();
      }

      show([1]);
      await holds(file(icons, tab.id), [1]);
      show([2]);
      await holds(file(icons, tab.id), [2]);
      show(null);
      await holds(file(icons, tab.id));
      show([3]);
      await holds(file(icons, tab.id), [3]);

      // Unlike its picture, a VPN tab's icon is kept.
      f.w.select(tab);
      await f.w.toggleVpn();
      (tab.page as FakePage).icon = Uint8List.fromList([4]);
      f.w.changed();
      await holds(file(icons, tab.id), [4]);

      f.w.closeTab(tab);
      await holds(file(icons, tab.id));
    },
  );

  test('a tab restored at start shows its kept icon before it loads, and '
      'files of tabs neither open nor still to restore go', () async {
    late final TabIcons icons;
    final f = Fixture(
      session: {
        'active': 0,
        'tabs': [
          {'id': 'shown', 'appId': 'browser', 'url': 'https://example.com/a'},
          {'id': 'later', 'appId': 'browser', 'url': 'https://example.com/b'},
        ],
      },
      keptIcon: (id) => icons.kept(id),
    );
    addTearDown(f.w.dispose);
    icons = await TabIcons.open(f.w, folder({'later': 2, 'closed': 3}));
    f.w.changed();
    await holds(file(icons, 'closed'));
    expect(file(icons, 'later').existsSync(), isTrue, reason: 'To restore.');

    await f.w.start();
    final later = f.w.tabs.firstWhere((tab) => tab.id == 'later');
    expect(later.unloaded, isNotNull);
    expect(later.icon, [2]);
  });
}
