import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/agent_cues.dart';
import 'package:relay_flutter/pages/page_surface.dart';
import 'package:relay_flutter/relay_api.dart';

import 'support/fake_page.dart';
import 'support/fixture.dart';

void main() {
  late Fixture f;
  late FakePage page;
  late AgentCues cues;

  Json call(
    String id,
    String operation, {
    Json arguments = const {},
    Object? output,
  }) => {
    'id': id,
    'runId': 'run',
    'name': 'app_call',
    'status': output == null ? 'running' : 'completed',
    'input': {
      'appId': 'browser',
      'operation': operation,
      'arguments': arguments,
    },
    'output': output,
  };
  Json tab([Json more = const {}]) => {'tabId': page.spec.id, ...more};

  Future<void> open(WidgetTester tester) async {
    f = Fixture()..runs = [run('running')];
    await f.w.loadConfig();
    await f.w.openApp(f.w.apps.first);
    f.w.conversationId = 'conversation';
    page = f.pages.single;
    cues = AgentCues(f.w);
  }

  Future<void> show(List<Json> tools) async {
    f.tools = tools;
    await f.w.refresh();
  }

  testWidgets('a step shows once, then what the agent does next', (
    tester,
  ) async {
    await open(tester);
    await show([call('search', 'browser.search')]);
    expect(page.cues, isEmpty, reason: 'nothing happened on the page yet');

    // The read had finished before the poll saw it.
    final read = call('1', 'browser.read', arguments: tab(), output: {});
    await show([read]);
    expect(page.cues.single?.now, AgentActivity.think);
    expect(page.cues.single?.step?.action, AgentActivity.read);
    await tester.pump(cueLasts ~/ 3);
    expect(page.cues.last?.now, AgentActivity.think);
    expect(page.cues.last?.step, isNull, reason: 'a renewal');

    await show([read, call('2', 'browser.search')]);
    expect(page.cues.last?.now, AgentActivity.search);
    expect(page.cues.last?.step, isNull);

    Json fill({Object? output}) => call(
      '3',
      'browser.fill',
      arguments: tab({
        'fields': [
          {'id': 'f1', 'value': 'Ada'},
          {'id': 'f2', 'value': true},
        ],
      }),
      output: output,
    );
    await show([read, fill()]);
    expect(page.cues.last?.now, AgentActivity.fill);
    expect(page.cues.last?.step, isNull, reason: 'not filled yet');
    await show([read, fill(output: {})]);
    expect(page.cues.last?.step?.targets, ['f1', 'f2']);

    // The run ends, or is stopped.
    f.runs = [run('completed')];
    await show(f.tools);
    expect(page.cues.last, isNull);
    final shown = page.cues.length;
    await tester.pump(cueLasts);
    expect(page.cues, hasLength(shown));
    cues.dispose();
    f.w.dispose();
  });

  testWidgets('the cue follows the agent to the page it opens', (tester) async {
    await open(tester);
    final read = call('1', 'browser.read', arguments: tab(), output: {});
    await show([read]);
    await f.w.openApp(f.w.apps.first);
    final opened = f.pages.last;
    await show([
      read,
      {
        'id': '2',
        'runId': 'run',
        'name': 'app_present',
        'status': 'completed',
        'input': {'appId': 'browser', 'intent': <String, Object?>{}},
        'output': {
          'status': 'applied',
          'context': {
            'state': {'tabId': opened.spec.id},
          },
        },
      },
    ]);
    expect(page.cues.last, isNull);
    expect(opened.cues.single?.step?.action, AgentActivity.open);
    cues.dispose();
    f.w.dispose();
  });

  testWidgets('a step completed during capture waits for the next renewal', (
    tester,
  ) async {
    await open(tester);
    await page.withoutAgent(() async {
      await show([
        call(
          'copy',
          'browser.copyImage',
          arguments: tab({'imageId': 'photo'}),
          output: {},
        ),
      ]);
      await tester.pump(cueLasts ~/ 3);
      expect(page.cues, [null]);
      return Uint8List(0);
    });
    await tester.pump(cueLasts ~/ 3);
    expect(page.cues.last?.step?.targets, ['photo']);
    await tester.pump(cueLasts ~/ 3);
    expect(page.cues.last?.step, isNull);
    cues.dispose();
    f.w.dispose();
  });

  testWidgets('a failed step has no movement', (tester) async {
    await open(tester);
    await show([
      call(
        '1',
        'browser.copyImage',
        arguments: tab({'imageId': 'image-1'}),
        output: {'error': 'That image is no longer on the page.'},
      ),
    ]);
    expect(page.cues.single?.now, AgentActivity.think);
    expect(page.cues.single?.step, isNull);
    cues.dispose();
    f.w.dispose();
  });
}

Json run(String status) => {'id': 'run', 'status': status};
