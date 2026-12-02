import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/tab_pictures.dart';
import 'package:relay_flutter/workspace.dart';

import 'support/fake_page.dart';
import 'support/fixture.dart';

/// Tab pictures for [f]'s workspace in a new folder; disposed before the
/// workspace, and the folder deleted after.
Future<TabPictures> pictures(Fixture f, {Map<String, int> kept = const {}}) {
  final folder = Directory.systemTemp.createTempSync('tab-pictures');
  addTearDown(() => folder.deleteSync(recursive: true));
  for (final MapEntry(key: id, value: byte) in kept.entries) {
    File('${folder.path}/$id.jpg').writeAsBytesSync([byte]);
  }
  return TabPictures.open(f.w, folder).then((pictures) {
    addTearDown(pictures.dispose);
    return pictures;
  });
}

File file(TabPictures pictures, String id) =>
    File('${pictures.folder.path}/$id.jpg');

/// A Browser tab whose page gives a one-byte picture, [byte].
Future<WorkspaceTab> pictured(Fixture f, int byte, {bool password = false}) =>
    f.w.openApp(f.w.apps[0]).then((tab) {
      (tab.page as FakePage).picture = (
        jpeg: Uint8List.fromList([byte]),
        password: password,
      );
      return tab;
    });

/// Waits up to a second for [file] to hold [bytes], or with none to be gone.
Future<void> holds(File file, [List<int>? bytes]) async {
  List<int>? now() => file.existsSync() ? file.readAsBytesSync() : null;
  for (var i = 0; i < 100 && !_same(now(), bytes); i++) {
    await Future<void>.delayed(const Duration(milliseconds: 10));
  }
  expect(now(), bytes);
}

bool _same(List<int>? a, List<int>? b) =>
    a == null ? b == null : b != null && a.join(',') == b.join(',');

void main() {
  test(
    'a tab is pictured when it leaves the screen, and shows it once unloaded',
    () async {
      final f = Fixture();
      addTearDown(f.w.dispose);
      await f.w.start();
      final keeper = await pictures(f);
      final tab = await pictured(f, 1);
      final page = tab.page as FakePage;
      void leave() {
        f.w.select(tab);
        f.w.newTab();
      }

      leave();
      expect(page.previews, 1);
      await holds(file(keeper, tab.id), [1]);
      leave();
      expect(page.previews, 1, reason: 'The same address, minutes later.');
      await Future<void>.delayed(Duration.zero);
      page
        ..url = 'https://example.com/next'
        ..picture = (jpeg: Uint8List.fromList([2]), password: false);
      leave();
      expect(page.previews, 2);
      await holds(file(keeper, tab.id), [2]);

      expect(f.w.unload(tab), isTrue);
      expect(await keeper.picture(tab), [2]);
    },
  );

  test(
    'no picture is kept of a VPN tab or a page with a password field, '
    'and a tab\'s picture goes when it closes or switches to a VPN',
    () async {
      final f = Fixture();
      addTearDown(f.w.dispose);
      await f.w.start();
      final keeper = await pictures(f);
      final login = await pictured(f, 1, password: true);
      final closing = await pictured(f, 2);
      final switching = await pictured(f, 3);
      f.w.newTab();
      for (final tab in [login, closing, switching]) {
        await keeper.keep(tab);
      }
      expect(file(keeper, login.id).existsSync(), isFalse);
      expect(file(keeper, closing.id).existsSync(), isTrue);

      f.w.closeTab(closing);
      await holds(file(keeper, closing.id));

      f.w.select(switching);
      await f.w.toggleVpn();
      await holds(file(keeper, switching.id));
      f.w.newTab();
      await keeper.keep(switching);
      expect(file(keeper, switching.id).existsSync(), isFalse);
    },
  );

  test('pictures of tabs neither open nor still to restore go, and an '
      'unloaded restored tab shows its own', () async {
    final f = Fixture(
      session: {
        'active': 0,
        'tabs': [
          {'id': 'shown', 'appId': 'browser', 'url': 'https://example.com/a'},
          {'id': 'later', 'appId': 'browser', 'url': 'https://example.com/b'},
        ],
      },
    );
    addTearDown(f.w.dispose);
    final keeper = await pictures(f, kept: {'later': 1, 'closed': 2});
    f.w.changed();
    await holds(file(keeper, 'closed'));
    expect(file(keeper, 'later').existsSync(), isTrue, reason: 'To restore.');

    await f.w.start();
    f.w.changed();
    final later = f.w.tabs.firstWhere((tab) => tab.id == 'later');
    expect(later.unloaded, isNotNull);
    expect(await keeper.picture(later), [1]);
  });
}
