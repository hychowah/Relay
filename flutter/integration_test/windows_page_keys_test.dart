// Windows check that Relay's own keys reach Relay while a page has the
// keyboard, against a real WebView2 and real key presses: Ctrl+1 gives the
// tab its number, Ctrl+T and Ctrl+Shift+B reach their handlers,
// Ctrl+Shift+F opens the toolbar's search box, which then gets the typing
// (bug report of 2026-12-06), and so does Ctrl+L. The page gets none of
// those keys, and a page showing something fullscreen keeps them. Run it on
// Windows from a copy of flutter/ on the Windows drive with
// `flutter test integration_test/windows_page_keys_test.dart -d windows`.
// It loads only its own page into a temporary WebView2 data folder. Leave the
// test window in front: its keys go to whichever window is.
import 'dart:ffi';
import 'dart:io';

import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/page_surface.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/relay_keys.dart';
import 'package:relay_flutter/tab_keys.dart';
import 'package:relay_flutter/tab_search.dart';
import 'package:relay_flutter/toolbar_search.dart';
import 'package:relay_flutter/web_page.dart';
import 'package:relay_flutter/windows_web_view.dart';
import 'package:relay_flutter/workspace.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:webview_flutter/webview_flutter.dart';

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('Relay keys reach Relay while a page has the keyboard', (
    tester,
  ) async {
    expect(Platform.isWindows, isTrue, reason: 'Run on Windows.');
    final data = await Directory.systemTemp.createTemp('relay-webview-test.');
    await registerWindowsWebView(data.path);
    final relay = RelayApi(Uri.parse('http://127.0.0.1:9'));
    final page = createWebPage(
      PageSpec(
        id: 'keys-tab',
        appId: 'browser',
        name: 'Browser',
        sessionId: 'page-keys-check',
        relayOrigin: Uri.parse('http://127.0.0.1:9'),
      ),
      (_) {},
    );
    addTearDown(page.dispose);
    final search = TabSearch(relay, pause: const Duration(days: 1));
    addTearDown(search.dispose);
    final w = Workspace(
      api: relay,
      deviceId: 'page-keys-check',
      pages: (spec, changed) => page,
      saveConversation: (_) async {},
    );
    addTearDown(w.dispose);
    final tab = WorkspaceTab(appId: 'browser', isBrowser: true);
    w
      ..tabs.add(tab)
      ..select(tab);
    final toolbar = ToolbarSearch(
      w,
      tabs: search,
      onSwitch: (_) {},
      onOpenApp: (_) {},
    );
    addTearDown(toolbar.dispose);
    SharedPreferences.setMockInitialValues({});
    final keys = TabKeys(w, await SharedPreferences.getInstance());
    addTearDown(keys.dispose);
    final numbers = windowsPageNumbers.listen((event) {
      keys.handlePageNumber(event.$1, event.$2, (_) {});
    });
    addTearDown(numbers.cancel);
    // The shell's Ctrl+T and Ctrl+Shift+B handlers; here they only count.
    var newTabKeys = 0, topBarKeys = 0;
    bool handle(KeyEvent event) {
      if (keys.handle(event, (_) {})) return true;
      if (const SingleActivator(
        LogicalKeyboardKey.keyT,
        control: true,
      ).accepts(event, HardwareKeyboard.instance)) {
        newTabKeys++;
        return true;
      }
      if (RelayKey.hideTopBar.accepts(event, repeats: false)) {
        topBarKeys++;
        return true;
      }
      return false;
    }

    HardwareKeyboard.instance.addHandler(handle);
    addTearDown(() => HardwareKeyboard.instance.removeHandler(handle));
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Column(
            children: [
              ToolbarSearchField(
                toolbar,
                tabs: const SizedBox(),
                child: const Text('Relay'),
              ),
              SizedBox(
                key: const Key('pane'),
                width: 640,
                height: 360,
                child: page.widget,
              ),
            ],
          ),
        ),
      ),
    );
    await page.ready.timeout(const Duration(seconds: 20));
    final controller = (page as dynamic).controller as WebViewController;

    Future<void> settle([int ms = 400]) async {
      final until = DateTime.now().add(Duration(milliseconds: ms));
      while (DateTime.now().isBefore(until)) {
        await Future<void>.delayed(const Duration(milliseconds: 50));
        await tester.pump();
      }
    }

    Future<void> until(bool Function() done, String reason) async {
      final deadline = DateTime.now().add(const Duration(seconds: 15));
      while (!done()) {
        expect(DateTime.now().isBefore(deadline), isTrue, reason: reason);
        await settle(100);
      }
    }

    Future<String> read(String script) async =>
        '${await controller.runJavaScriptReturningResult(script)}'.replaceAll(
          '"',
          '',
        );

    // The page notes each key it gets with Ctrl by its place on the
    // keyboard. Typing is checked by the box's text, not its letters: an
    // input method, such as Windows' Zhuyin, may change them.
    await controller.loadHtmlString('''<!doctype html><title>Keys</title>
      <body style="margin:0">
      <textarea id="box" style="margin:20px;width:300px;height:80px"></textarea>
      <div id="player" style="margin:20px;width:200px;height:100px;background:#246"
        onclick="this.requestFullscreen()"></div>
      <script>
        window.typed = 0;
        window.keys = [];
        addEventListener('keydown', (e) => {
          if (e.key === 'Control' || e.key === 'Shift') return;
          if (e.ctrlKey) keys.push(e.code); else typed++;
        }, true);
        document.title = 'ready';
      </script>''');
    await until(() => page.title == 'ready', 'the page did not load');

    Future<void> click(Offset at) async {
      final pane = tester.getTopLeft(find.byKey(const Key('pane')));
      await tester.tapAt(pane + at, kind: PointerDeviceKind.mouse);
      await settle();
    }

    Future<void> press(List<(int, int)> chord) async {
      await _press(chord);
      await settle();
    }

    // What the page has had, for a failure to report.
    Future<String> state() => read(
      'JSON.stringify({focus: document.hasFocus(), box: box.value, typed, keys})',
    );

    // A click on the box gives the page the keyboard: typing reaches it.
    await click(const Offset(100, 60));
    await press([_x]);
    expect(await read('box.value.length > 0'), 'true', reason: await state());

    // Ctrl+1 gives the shown tab its number; Ctrl+T and Ctrl+Shift+B reach
    // their handlers. The page gets none of them.
    await press([_ctrl, _one]);
    expect(keys.numberOf(tab), 1, reason: await state());
    final holding = _press([_ctrl, _one], hold: true);
    await until(
      () => keys.holdFeedback?.number == 1,
      'no feedback while holding Ctrl+1',
    );
    await holding;
    await settle();
    expect(keys.locked(1), isTrue);
    await press([_ctrl, _one]);
    expect(keys.numberOf(tab), 1);
    await _press([_ctrl, _one], hold: true);
    await settle();
    expect(keys.numberOf(tab), isNull);
    await press([_ctrl, _t]);
    expect(newTabKeys, 1, reason: await state());
    await press([_ctrl, _shift, _b]);
    expect(topBarKeys, 1, reason: await state());
    expect(await read('keys.join()'), '');

    // A page showing something fullscreen keeps the keys.
    await click(const Offset(100, 180));
    await until(() => page.browser!.fullScreen, 'no fullscreen');
    await press([_ctrl, _t]);
    expect(newTabKeys, 1);
    expect(await read('keys.join()'), 'KeyT');
    await press([_escape]);
    await until(() => !page.browser!.fullScreen, 'Escape did not end it');

    // Ctrl+Shift+F opens the tab search from the box, and the search, not
    // the page, gets what is typed next.
    await click(const Offset(100, 60));
    expect(await read('document.hasFocus()'), 'true');
    final typed = await read('box.value');
    await press([_ctrl, _shift, _f]);
    expect(search.open, isTrue, reason: await state());
    expect(await read('document.hasFocus()'), 'false');
    await press([_a]);
    await press([_b]);
    expect(search.query, isNotEmpty, reason: await state());
    expect(await read('box.value'), typed);
    expect(await read('keys.join()'), 'KeyT');

    // Ctrl+L from the box opens the search box too; the page never gets it.
    await click(const Offset(100, 60));
    expect(toolbar.isOpen, isFalse, reason: await state());
    expect(await read('document.hasFocus()'), 'true');
    await press([_ctrl, _l]);
    expect(toolbar.isOpen, isTrue, reason: await state());
    expect(await read('document.hasFocus()'), 'false');
    expect(await read('box.value'), typed);
    expect(await read('keys.join()'), 'KeyT');

    await tester.pumpWidget(const SizedBox());
  });
}

final _user32 = DynamicLibrary.open('user32.dll');

// Each key's code and the scan code a keyboard sends with it; WebView2
// ignores a key without its scan code.
const _ctrl = (0x11, 0x1D), _shift = (0x10, 0x2A), _escape = (0x1B, 0x01);
const _a = (0x41, 0x1E), _b = (0x42, 0x30), _f = (0x46, 0x21);
const _t = (0x54, 0x14), _x = (0x58, 0x2D), _one = (0x31, 0x02);
const _l = (0x4C, 0x26);

/// Presses [chord] through Windows itself, each key down in order and up in
/// reverse, so it reaches the focused page and the window as a person's
/// keys would.
Future<void> _press(List<(int, int)> chord, {bool hold = false}) async {
  final foreground = _user32.lookupFunction<IntPtr Function(), int Function()>(
    'GetForegroundWindow',
  );
  final owner = _user32
      .lookupFunction<
        Uint32 Function(IntPtr, Pointer<Uint32>),
        int Function(int, Pointer<Uint32>)
      >('GetWindowThreadProcessId');
  final memory = DynamicLibrary.open('kernel32.dll')
      .lookupFunction<IntPtr Function(Uint32, IntPtr), int Function(int, int)>(
        'LocalAlloc',
      );
  // The keys go to whichever window is in front; never press them in another
  // program. The 4 bytes are not freed; the test ends soon after.
  final process = Pointer<Uint32>.fromAddress(memory(0x40, 4));
  owner(foreground(), process);
  expect(process.value, pid, reason: 'Another program is in front.');
  final press = _user32
      .lookupFunction<
        Void Function(Uint8, Uint8, Uint32, IntPtr),
        void Function(int, int, int, int)
      >('keybd_event');
  const keyUp = 0x0002;
  for (final (key, scan) in chord) {
    press(key, scan, 0, 0);
  }
  if (hold) await Future<void>.delayed(const Duration(milliseconds: 800));
  for (final (key, scan) in chord.reversed) {
    press(key, scan, keyUp, 0);
  }
}
