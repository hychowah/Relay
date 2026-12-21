import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/agent_screen.dart';
import 'package:relay_flutter/relay_api.dart';

import 'support/browser_tab.dart';
import 'support/fake_page.dart';
import 'support/fixture.dart';

class _Page extends FakePage {
  _Page(super.spec, super.changed);
  bool allowed = true;
  int snapshots = 0;
  VoidCallback? duringCapture;

  @override
  Future<bool> screenAllowed() async => allowed;
  @override
  Future<Uint8List> snapshot() async {
    snapshots++;
    duringCapture?.call();
    return base64Decode(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    );
  }
}

void main() {
  final binding = TestWidgetsFlutterBinding.ensureInitialized();
  test('a screen never follows a pending or unconfirmed navigation', () async {
    binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final f = Fixture();
    final w = f.w;
    addTearDown(w.dispose);
    await w.start();
    final tab = await w.openApp(w.apps.first);
    final page = _Page((tab.page as FakePage).spec, (_) {});
    tab.page = page;
    await w.send('Look at this');
    final token = tab.token;
    page.pending = Completer<Json>();
    f.commands = [f.command('open', 'browser')];
    final refresh = w.refresh();
    await Future<void>.delayed(Duration.zero);
    expect(page.lastCommand?['id'], 'open');
    await expectLater(w.agentScreen('browser', tab.token), throwsStateError);
    page.pending!.complete({'status': 'failed'});
    await refresh;
    await expectLater(w.agentScreen('browser', token), throwsStateError);
    expect(page.snapshots, 0);
  });

  test(
    'only a visible, unchanged, checked pane can supply a fresh screen',
    () async {
      binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      final w = Fixture().w;
      addTearDown(w.dispose);
      final tab = browserTab('first', 'News', 'https://news.test');
      final page = _Page((tab.page as FakePage).spec, (_) {});
      tab.page = page;
      w.tabs.add(tab);
      w.select(tab);
      final token = tab.token;
      Future<String> read() => w.agentScreen('browser', token);
      expect(await read(), startsWith('iVBOR'));
      await expectLater(w.agentScreen('room', token), throwsStateError);
      await expectLater(w.agentScreen('browser', 'old'), throwsStateError);
      w.pageShown = false;
      await expectLater(read(), throwsStateError);
      w.pageShown = true;
      page.allowed = false;
      await expectLater(read(), throwsStateError);
      expect(page.snapshots, 1);
      page.allowed = true;
      page.duringCapture = () => page.allowed = false;
      await expectLater(read(), throwsStateError);
      page.allowed = true;
      page.duringCapture = () => w.select(tab);
      await expectLater(read(), throwsStateError);
      expect(page.snapshots, 3);
    },
  );
}
