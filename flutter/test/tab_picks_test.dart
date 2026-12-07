import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter/tab_picks.dart';
import 'package:relay_flutter/workspace.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/browser_tab.dart';

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));

  test('a pick counts for its website or app toward the same text or its '
      'start, and is still there after a restart', () async {
    final prefs = await SharedPreferences.getInstance();
    final picks = TabPicks(prefs);
    final chat = browserTab('a', 'Claude', 'https://claude.ai/new');
    final sameSite = browserTab('b', 'Projects', 'https://claude.ai/projects');
    final docs = browserTab('c', 'Claude docs', 'https://docs.claude.com/');
    final file = browserTab('d', 'Claude notes', 'file:///notes.html');
    final app = WorkspaceTab(appId: 'research', name: 'Claude report');

    picks.add(chat, '  Claude ');
    picks.add(chat, 'claude');
    picks.add(app, 'claude');
    picks.add(file, 'claude');
    picks.add(docs, '');

    expect(picks.count(chat, 'cla'), 2);
    expect(picks.count(sameSite, 'CLAUDE'), 2);
    expect(picks.count(chat, 'claude code'), 0);
    expect(picks.count(chat, ''), 0);
    expect(picks.count(docs, 'c'), 0);
    expect(picks.count(file, 'claude'), 0);
    expect(picks.count(WorkspaceTab(appId: 'research'), 'c'), 1);

    final restarted = TabPicks(prefs);
    expect(restarted.count(chat, 'claude'), 2);
    expect(restarted.count(app, 'claude'), 1);
  });

  test('only the 200 website-and-text pairs picked last are kept', () async {
    final picks = TabPicks(await SharedPreferences.getInstance());
    final first = browserTab('a', 'First', 'https://first.test/');
    final later = browserTab('b', 'Later', 'https://later.test/');
    picks.add(first, 'one');
    picks.add(later, 'two');
    for (var i = 0; i < 198; i++) {
      picks.add(later, 'text $i');
    }
    // Picked again, the oldest pair becomes the newest.
    picks.add(first, 'one');
    picks.add(later, 'more');

    expect(picks.count(first, 'one'), 2);
    expect(picks.count(later, 'two'), 0);
  });
}
