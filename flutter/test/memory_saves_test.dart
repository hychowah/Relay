import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/memory_saves.dart';
import 'package:relay_flutter/relay_records.dart';

ToolRecord save(String id, Object? output, [String status = 'completed']) =>
    ToolRecord.fromJson({
      'id': id,
      'runId': 'run',
      'name': 'memory_save',
      'status': status,
      'output': output,
    });

void main() {
  testWidgets('Undo forgets only from the newest save, then shows Forgotten', (
    tester,
  ) async {
    final forgotten = <String>[];
    // Two replies: the second corrected the first's memory, keeping its id.
    final first = [
      save('a', {'id': 'm1', 'content': 'Use 4 spaces.'}),
      save('b', {'error': 'This memory was forgotten by the user'}),
      save('c', null, 'running'),
    ];
    final second = [
      save('d', {'id': 'm1', 'content': 'Use 2 spaces.'}),
    ];
    final newest = newestMemorySaves([...first, ...second]);
    Future<void> show(Set<String> memoryIds) => tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Column(
            children: [
              for (final tools in [first, second])
                MemorySaves(
                  tools: tools,
                  newest: newest,
                  memoryIds: memoryIds,
                  onForget: (id) async => forgotten.add(id),
                ),
            ],
          ),
        ),
      ),
    );

    await show({'m1'});
    expect(find.text('Remembered: Use 4 spaces.'), findsOneWidget);
    expect(find.text('Remembered: Use 2 spaces.'), findsOneWidget);
    expect(find.textContaining('forgotten by the user'), findsNothing);
    expect(find.text('Undo'), findsOneWidget, reason: 'Only the newest save');

    await tester.tap(find.text('Undo'));
    await tester.pumpAndSettle();
    expect(forgotten, isEmpty, reason: 'Undo asks for a second click');
    await tester.pump(const Duration(milliseconds: 400));
    await tester.tap(find.text('Forget'));
    await tester.pumpAndSettle();
    expect(forgotten, ['m1']);

    await show({});
    expect(find.text('Forgotten: Use 2 spaces.'), findsOneWidget);
    expect(find.text('Undo'), findsNothing);
  });
}
