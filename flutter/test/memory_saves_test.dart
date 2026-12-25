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
  testWidgets('Undo takes back the value that stands, then the one before', (
    tester,
  ) async {
    final undone = <String>[];
    // Two replies: the second corrected the first's memory.
    final first = [
      save('a', {'id': 'm1', 'versionId': 'v1', 'content': 'Use 4 spaces.'}),
      save('b', {'error': 'The user forgot this memory.'}),
      save('c', null, 'running'),
    ];
    final second = [
      save('d', {'id': 'm1', 'versionId': 'v2', 'content': 'Use 2 spaces.'}),
    ];
    Future<void> show(Set<String> ids, Map<String, String> versions) =>
        tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: Column(
                children: [
                  for (final tools in [first, second])
                    MemorySaves(
                      tools: tools,
                      memoryIds: ids,
                      versions: versions,
                      onUndo: (id) async => undone.add(id),
                    ),
                ],
              ),
            ),
          ),
        );

    await show({'m1'}, {'v1': 'replaced', 'v2': 'stands'});
    expect(find.text('Remembered: Use 4 spaces.'), findsOneWidget);
    expect(find.text('Remembered: Use 2 spaces.'), findsOneWidget);
    expect(find.textContaining('forgot this memory'), findsNothing);
    expect(find.text('Undo'), findsOneWidget, reason: 'Only what stands');

    await tester.tap(find.text('Undo'));
    await tester.pumpAndSettle();
    expect(undone, isEmpty, reason: 'Undo asks for a second click');
    await tester.pump(const Duration(milliseconds: 400));
    await tester.tap(find.text('Take back'));
    await tester.pumpAndSettle();
    expect(undone, ['v2']);

    await show({'m1'}, {'v1': 'stands'});
    expect(find.text('Undone: Use 2 spaces.'), findsOneWidget);
    expect(find.text('Undo'), findsOneWidget, reason: 'On the first again');

    await show({}, {});
    expect(find.text('Forgotten: Use 4 spaces.'), findsOneWidget);
    expect(find.text('Undo'), findsNothing);
  });

  testWidgets('a line says when its value holds; an old save has no Undo', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: MemorySaves(
            tools: [
              save('a', {
                'id': 'm1',
                'versionId': 'v1',
                'content': 'Use 20 mm.',
                'appliesTo': 'bench prototype',
                'appliesFrom': 'the next build',
                'projectName': 'Arm',
              }),
              save('b', {'id': 'm2', 'content': 'Use tables.'}),
            ],
            memoryIds: const {'m1', 'm2'},
            versions: const {'v1': 'replaced'},
            onUndo: (_) async {},
          ),
        ),
      ),
    );
    expect(
      find.text(
        'Remembered in Arm: Use 20 mm. (only for bench prototype, from the next build)',
      ),
      findsOneWidget,
    );
    expect(find.text('Remembered: Use tables.'), findsOneWidget);
    expect(find.text('Undo'), findsNothing);
  });
}
