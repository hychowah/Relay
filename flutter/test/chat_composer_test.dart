import 'dart:convert';

import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/phone_bar_hiding.dart';
import 'package:relay_flutter/relay_api.dart';

import 'support/fixture.dart';

final box = find.byKey(const ValueKey('message-box'));

void main() {
  WidgetController.hitTestWarningShouldBeFatal = true;

  /// Chat with [model]; no poll runs, so what a test sets stays.
  Future<Fixture> open(
    WidgetTester tester, {
    Json model = const {'mode': 'deepseek', 'model': 'deepseek-flash'},
    Size size = const Size(1200, 800),
  }) async {
    final f = Fixture();
    f.w
      ..conversationId = 'conversation'
      ..provider = model;
    tester.view.physicalSize = size;
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(
      RelayApp(
        workspace: f.w,
        initialChatOpen: true,
        saveDraft: (_) async {},
        phoneBar: size.width < 720 ? PhoneBarHiding() : null,
      ),
    );
    await tester.pumpAndSettle();
    return f;
  }

  void run(Fixture f, {required bool running}) => f.w
    ..snapshot = ConversationSnapshot.fromJson({
      'messages': [],
      'runs': [
        if (running) {'id': 'run', 'status': 'running'},
      ],
    })
    ..changed();

  /// A running reply's ring never settles.
  Future<void> settle(WidgetTester tester) async {
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
  }

  /// Answers the settings calls with [keys]' models, and keeps what is saved.
  List<Json> providers(Fixture f, Map<String, String> keys) {
    final saved = <Json>[];
    f.service = (request) {
      if (request.url.path == '/api/config' && saved.isNotEmpty) {
        return http.Response(
          jsonEncode({'apps': apps, 'provider': saved.last}),
          200,
        );
      }
      if (request.url.path != '/api/settings/provider') return null;
      if (request.method == 'POST') {
        saved.add(jsonDecode(request.body) as Json);
        return http.Response('{}', 200);
      }
      final mode = request.url.queryParameters['mode'];
      return http.Response(
        jsonEncode({
          'mode': mode,
          'model': keys[mode] ?? 'default-model',
          'hasKey': keys.containsKey(mode),
          'keyStatus': 'from key-gate',
        }),
        200,
      );
    };
    return saved;
  }

  testWidgets('the model menu switches between the models that have a key', (
    tester,
  ) async {
    final f = await open(tester);
    final saved = providers(f, {
      'deepseek': 'deepseek-flash',
      'anthropic': 'claude-sonnet-5-6',
    });
    await tester.tap(find.text('deepseek-flash'));
    await tester.pumpAndSettle();
    expect(find.text('DeepSeek'), findsOneWidget);
    expect(find.text('Claude'), findsOneWidget);
    expect(find.text('OpenAI'), findsNothing);
    await tester.tap(find.text('claude-sonnet-5-6'));
    await tester.pumpAndSettle();
    expect(saved, [
      {'mode': 'anthropic', 'model': 'claude-sonnet-5-6'},
    ]);
    expect(f.w.provider['model'], 'claude-sonnet-5-6');
    // The menu stays open for the other settings.
    await tester.tap(find.text('Detailed'));
    await tester.pumpAndSettle();
    expect(find.text('claude-sonnet-5-6, detailed'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('while Relay works the model waits, and a failed list says so', (
    tester,
  ) async {
    final f = await open(tester);
    final saved = providers(f, {'anthropic': 'claude-sonnet-5-6'});
    run(f, running: true);
    await settle(tester);
    await tester.tap(find.text('deepseek-flash'));
    await settle(tester);
    expect(
      find.text('Model and effort can change once Relay is done.'),
      findsOneWidget,
    );
    await tester.tap(find.text('claude-sonnet-5-6'));
    await settle(tester);
    expect(saved, isEmpty);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await settle(tester);

    f.service = (request) => request.url.path == '/api/settings/provider'
        ? http.Response('{"error":"Down"}', 500)
        : null;
    await tester.tap(find.text('deepseek-flash'));
    await settle(tester);
    expect(find.text('Could not load your other models.'), findsOneWidget);
    expect(find.text('Other models and keys…'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('Enter keeps the message while Relay works, and says so', (
    tester,
  ) async {
    final f = await open(tester);
    String? hint() => tester.widget<TextField>(box).decoration!.hintText;
    expect(hint(), 'Ask Relay');
    run(f, running: true);
    await settle(tester);
    expect(hint(), 'Write your next message while Relay works');
    final notice = find.text(
      'Relay is still working. Your message is kept here.',
    );
    await tester.tap(box);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await settle(tester);
    expect(notice, findsNothing);

    await tester.enterText(box, 'And the lamp?');
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await settle(tester);
    expect(f.sent, isNull);
    expect(find.text('And the lamp?'), findsOneWidget);
    expect(notice, findsOneWidget);
    await tester.tap(find.byTooltip('Dismiss'));
    await settle(tester);
    expect(notice, findsNothing);

    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await settle(tester);
    expect(notice, findsOneWidget);
    await tester.pump(const Duration(seconds: 6));
    expect(notice, findsNothing);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('Esc closes an open menu first, leaves the input method alone, '
      'and then stops the reply', (tester) async {
    final f = await open(tester);
    final stops = <String>[];
    f.service = (request) {
      if (request.url.path.endsWith('/cancel')) stops.add(request.url.path);
      return null;
    };
    Future<void> escape() async {
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await settle(tester);
    }

    await tester.tap(box);
    await escape();
    expect(stops, isEmpty);
    run(f, running: true);
    await settle(tester);

    for (final (button, item) in [
      (find.text('deepseek-flash'), 'Answer length'),
      (find.byTooltip('Conversation options'), 'Hide all steps'),
    ]) {
      await tester.tap(button);
      await settle(tester);
      expect(find.text(item), findsOneWidget);
      await escape();
      expect(find.text(item), findsNothing);
      expect(stops, isEmpty);
    }

    await tester.tap(box);
    tester.testTextInput.updateEditingValue(
      const TextEditingValue(
        text: 'nihon',
        selection: TextSelection.collapsed(offset: 5),
        composing: TextRange(start: 0, end: 5),
      ),
    );
    await settle(tester);
    await escape();
    expect(stops, isEmpty);
    await tester.enterText(box, 'nihon');
    await escape();
    expect(stops, hasLength(1));
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('on a desktop Esc still works after a mouse click anywhere in '
      'the panel', (tester) async {
    final f = await open(tester);
    final stops = <String>[];
    f.service = (request) {
      if (request.url.path.endsWith('/cancel')) stops.add(request.url.path);
      return null;
    };
    Future<void> click(Finder on) async {
      await tester.tap(on, kind: PointerDeviceKind.mouse);
      await settle(tester);
    }

    Future<void> escape() async {
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await settle(tester);
    }

    await click(box);
    await tester.enterText(box, 'Hello');
    await settle(tester);
    await click(find.byTooltip('Send message'));
    expect(f.sent, isNotNull);
    run(f, running: true);
    await settle(tester);
    await escape();
    expect(stops, hasLength(1));

    for (final (button, item) in [
      (find.text('deepseek-flash'), 'Answer length'),
      (find.byTooltip('Conversation options'), 'Hide all steps'),
    ]) {
      await click(button);
      expect(find.text(item), findsOneWidget);
      await escape();
      expect(find.text(item), findsNothing);
      expect(stops, hasLength(1));
    }
    // A choice made in a menu leaves the keyboard in the panel too.
    await click(find.text('deepseek-flash'));
    await click(find.text('Detailed'));
    await escape();
    expect(stops, hasLength(1));
    await escape();
    expect(stops, hasLength(2));
    // The header takes no focus of its own.
    await click(find.text('Personal workspace'));
    await escape();
    expect(stops, hasLength(3));
    await tester.pumpWidget(const SizedBox());
  }, variant: TargetPlatformVariant.desktop());

  testWidgets('the box fits a phone with large text, and its controls are '
      'large enough to press', (tester) async {
    tester.platformDispatcher.textScaleFactorTestValue = 1.6;
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    final f = await open(
      tester,
      size: const Size(360, 740),
      model: {
        'mode': 'openai',
        'model': 'a-model-with-quite-a-long-name',
        'supportsReasoningEffort': true,
      },
    );
    await tester.enterText(box, 'Hello');
    await tester.pumpAndSettle();
    final send = find.widgetWithIcon(IconButton, Icons.arrow_upward_rounded);
    expect(tester.getSize(send).shortestSide, greaterThanOrEqualTo(44));
    await tester.tap(find.textContaining('a-model-with'));
    await tester.pumpAndSettle();
    expect(find.text('Connection default'), findsOneWidget);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    run(f, running: true);
    await settle(tester);
    final stop = find.widgetWithText(OutlinedButton, 'Stop');
    expect(tester.getSize(stop).height, greaterThanOrEqualTo(44));
    await tester.pumpWidget(const SizedBox());
  });
}
