import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/pages/page_keyboard.dart';

void main() {
  test('the Mac window gets the letters by character and the tab numbers by '
      'key code', () async {
    TestWidgetsFlutterBinding.ensureInitialized();
    final sent = <Object?>[];
    const window = MethodChannel('app.relay/browser');
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(window, (call) async {
      if (call.method == 'relayKeys') sent.add(call.arguments);
      return null;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(window, null));

    sendRelayKeys();
    await pumpEventQueue();

    // macOS key codes of the top row's 0 to 9 (kVK_ANSI_0 to kVK_ANSI_9).
    const codes = [0x1D, 0x12, 0x13, 0x14, 0x15, 0x17, 0x16, 0x1A, 0x1C, 0x19];
    expect(sent, [
      [
        {'shift': true, 'character': 'f'},
        {'shift': false, 'character': 'l'},
        {'shift': true, 'character': 'b'},
        {'shift': false, 'character': 't'},
        {'shift': false, 'character': '`'},
        for (final code in codes) {'shift': false, 'keyCode': code},
      ],
    ]);
  });
}
