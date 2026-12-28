// Mac check, with real mouse and key input, that only the user's press on a
// web page takes the keyboard from Relay's text field, never the page's own
// script. Before, a script took it while the field kept its focus, and
// Flutter's engine gave the field each key the page left unused, so the
// letters arrived and the spaces did not (bug report of 2026-12-01). Also
// that Cmd+Shift+F opens the tab search from a text box on the page, which
// AppKit would give the key to first (bug report of 2026-12-02), that Cmd+1
// from that box gives the shown tab its number key, that Cmd+T from it
// reaches Relay, which opens a new tab with it (main.dart), that Cmd+L from
// it opens the toolbar's search box, and that a tab search pick gives the
// page the keyboard, so a space reaches it (as reported 2026-12-03). And that
// a key the page does not use reaches it once, where AppKit's window gave it
// back to the page thousands of times a second (found 2026-12-24). A debug
// build's runner queues AppKit events, as for
// highlight_clicks_test.dart. Run it from WSL with
// `npm run test:mac -- page_keyboard_test.dart` on a Mac that is awake,
// unlocked and left alone for about half a minute.
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/pages/page_keyboard.dart';
import 'package:relay_flutter/page_press.dart';
import 'package:relay_flutter/pages/page_surface.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/tab_keys.dart';
import 'package:relay_flutter/tab_search.dart';
import 'package:relay_flutter/desktop_bar.dart';
import 'package:relay_flutter/toolbar_search.dart';
import 'package:relay_flutter/pages/web_page.dart';
import 'package:relay_flutter/window_capture.dart';
import 'package:relay_flutter/workspace.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:webview_flutter/webview_flutter.dart';

void main() {
  final binding = IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('only a press on the page takes the keyboard from the field, '
      'Cmd+Shift+F takes it to the tab search, Cmd+1 gives a tab its number, '
      'Cmd+T and Cmd+L reach Relay, and a tab search pick gives it to the '
      'page', (tester) async {
    expect(Platform.isMacOS, isTrue, reason: 'Run on macOS.');
    binding.shouldPropagateDevicePointerEvents = true;
    addTearDown(() => binding.shouldPropagateDevicePointerEvents = false);
    // As main.dart starts the Mac window.
    listenForPagePresses();
    sendRelayKeys();
    final page = createWebPage(
      PageSpec(
        id: 'keyboard-tab',
        appId: 'browser',
        name: 'Browser',
        sessionId: 'keyboard-check',
        relayOrigin: Uri.parse('http://127.0.0.1:9'),
      ),
      (_) {},
      records: RelayApi(Uri.parse('http://127.0.0.1:9')),
    );
    addTearDown(page.dispose);
    final text = TextEditingController();
    final focus = FocusNode();
    addTearDown(focus.dispose);
    final shown = ValueNotifier(0);
    final search = TabSearch(
      RelayApi(Uri.parse('http://127.0.0.1:9')),
      pause: const Duration(days: 1),
    );
    addTearDown(search.dispose);
    // The shown tab, for the number keys; their settings stay in memory.
    final w = Workspace(
      api: RelayApi(Uri.parse('http://127.0.0.1:9')),
      deviceId: 'keyboard-check',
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
    bool tabKey(KeyEvent event) => keys.handle(event, (_) {});
    HardwareKeyboard.instance.addHandler(tabKey);
    addTearDown(() => HardwareKeyboard.instance.removeHandler(tabKey));
    // The shell opens a new tab on Cmd+T; here it is only counted.
    var newTabKeys = 0;
    bool newTabKey(KeyEvent event) {
      if (event is! KeyDownEvent ||
          event.logicalKey != LogicalKeyboardKey.keyT ||
          !HardwareKeyboard.instance.isMetaPressed) {
        return false;
      }
      newTabKeys++;
      return true;
    }

    HardwareKeyboard.instance.addHandler(newTabKey);
    addTearDown(() => HardwareKeyboard.instance.removeHandler(newTabKey));
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Column(
            children: [
              Padding(
                padding: const EdgeInsets.all(12),
                child: Row(
                  children: [
                    Expanded(
                      child: TextField(controller: text, focusNode: focus),
                    ),
                    SizedBox(width: 420, child: ToolbarSearchField(toolbar)),
                  ],
                ),
              ),
              Expanded(
                child: ValueListenableBuilder(
                  valueListenable: shown,
                  builder: (_, _, _) => PageSlot(page: page),
                ),
              ),
            ],
          ),
        ),
      ),
    );
    await page.ready.timeout(const Duration(seconds: 20));
    final controller = (page as dynamic).controller as WebViewController;
    // A long page, so a space it receives scrolls it, as on most sites.
    await controller.loadHtmlString(
      '<!doctype html><title>Keys</title>'
      '<body style="height:5000px;font:24px sans-serif;margin:40px">'
      '<a id="link" href="#">A link</a> Words to click on.'
      '<textarea id="box" style="position:absolute;left:40px;top:300px;'
      'width:400px;height:100px"></textarea>',
      baseUrl: 'https://example.com/',
    );
    const channel = MethodChannel('app.relay/browser');

    Future<void> settle([int ms = 300]) async {
      final until = DateTime.now().add(Duration(milliseconds: ms));
      while (DateTime.now().isBefore(until)) {
        await Future<void>.delayed(const Duration(milliseconds: 50));
        shown.value++;
        await tester.pump();
      }
    }

    // Where AppKit sends each press, for a failure to report.
    final routed = <String>[];
    Future<void> click(Offset at) async {
      for (final type in ['down', 'up']) {
        final sent = await channel.invokeMethod<Map>('mouse', {
          'type': type,
          'x': at.dx,
          'y': at.dy,
        });
        routed.add('$type $sent');
        await Future<void>.delayed(const Duration(milliseconds: 40));
      }
      await settle();
    }

    Future<void> type(
      String keys, {
      bool command = false,
      bool shift = false,
    }) async {
      await channel.invokeMethod('keys', {
        'text': keys,
        'command': command,
        'shift': shift,
      });
      await settle(500);
    }

    Future<bool> pageHasKeyboard() async =>
        '${await controller.runJavaScriptReturningResult('document.hasFocus()')}' ==
        'true';

    await settle(1000);
    final field = tester.getCenter(find.byType(TextField));
    final onPage =
        tester.getTopLeft(find.byType(PageSlot)) + const Offset(300, 200);

    await click(field);
    await type('ab');
    expect(text.text, 'ab', reason: '$routed');

    // A press on the page keeps the keyboard there.
    await click(onPage);
    expect(focus.hasFocus, isFalse, reason: '$routed');
    expect(await pageHasKeyboard(), isTrue, reason: '$routed');

    // A key the page does not use reaches it once, not over and over.
    await controller.runJavaScript(
      'window.keys = 0; addEventListener("keydown", () => keys++)',
    );
    await type('ab');
    expect(
      '${await controller.runJavaScriptReturningResult('keys === 2')}',
      'true',
      reason: '$routed',
    );
    expect(text.text, 'ab');

    // The page's own script cannot take the keyboard while the field has it.
    await click(field);
    expect(focus.hasFocus, isTrue, reason: '$routed');
    await controller.runJavaScript('document.getElementById("link").focus()');
    await settle();
    expect(await pageHasKeyboard(), isFalse);
    await type('c d');
    expect(text.text, 'abc d');

    // Cmd+Shift+F reaches Relay from a text box on the page, and the tab
    // search takes the keyboard from it.
    await click(
      tester.getTopLeft(find.byType(PageSlot)) + const Offset(100, 340),
    );
    await type('ab');
    Future<String> box() async =>
        '${await controller.runJavaScriptReturningResult('document.getElementById("box").value === "ab"')}';
    expect(await box(), 'true', reason: '$routed');
    await type('f', command: true, shift: true);
    expect(search.open, isTrue, reason: '$routed');
    await type('cd');
    expect(search.query, 'cd', reason: '$routed');
    expect(await box(), 'true');

    // Cmd+1 reaches Relay from the box too, and gives the tab its number.
    await click(
      tester.getTopLeft(find.byType(PageSlot)) + const Offset(100, 340),
    );
    expect(await pageHasKeyboard(), isTrue, reason: '$routed');
    await type('1', command: true);
    expect(keys.numberOf(tab), 1, reason: '$routed');
    expect(await box(), 'true');

    Future<void> holdNumber() async {
      for (final phase in ['down', 'up']) {
        await channel.invokeMethod('keys', {
          'text': '1',
          'command': true,
          'phase': phase,
        });
        await settle(phase == 'down' ? 800 : 100);
      }
    }

    await holdNumber();
    expect(keys.locked(1), isTrue);
    await type('1', command: true);
    expect(keys.numberOf(tab), 1);
    await holdNumber();
    expect(keys.numberOf(tab), isNull);
    expect(await box(), 'true');

    // Cmd+T reaches Relay from the box as well, each time it is pressed.
    expect(await pageHasKeyboard(), isTrue, reason: '$routed');
    await type('t', command: true);
    await type('t', command: true);
    expect(newTabKeys, 2, reason: '$routed');
    expect(await box(), 'true');

    // Cmd+L reaches Relay from the box too, and opens the toolbar's search
    // box, which takes the keyboard.
    expect(await pageHasKeyboard(), isTrue, reason: '$routed');
    await type('l', command: true);
    expect(toolbar.isOpen, isTrue, reason: '$routed');
    expect(await pageHasKeyboard(), isFalse, reason: '$routed');
    expect(await box(), 'true');

    // A tab search pick hands its page the keyboard from Relay's field
    // (tab_search_box.dart), so a space scrolls the page instead of reaching
    // the field.
    await controller.runJavaScript('document.activeElement.blur()');
    await click(field);
    expect(await pageHasKeyboard(), isFalse, reason: '$routed');
    page.takeKeyboard();
    await settle();
    expect(await pageHasKeyboard(), isTrue, reason: '$routed');
    await type(' ');
    expect(text.text, 'abc d');
    expect(
      '${await controller.runJavaScriptReturningResult('window.scrollY > 0')}',
      'true',
    );
  });
}
