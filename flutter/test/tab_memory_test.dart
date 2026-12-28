import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/gestures.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:relay_flutter/main.dart';
import 'package:relay_flutter/pages/page_surface.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/tab_memory.dart';
import 'package:relay_flutter/tab_pictures.dart';
import 'package:relay_flutter/tab_preview.dart';
import 'package:relay_flutter/workspace.dart';
import 'package:relay_flutter/workspace_tabs.dart';

import 'support/fixture.dart';

/// A PNG of [width] by [height] pixels; run it in runAsync.
Future<Uint8List> _png(int width, int height) async {
  final recorder = ui.PictureRecorder();
  Canvas(recorder).drawColor(const Color(0xFF3366CC), BlendMode.src);
  final image = await recorder.endRecording().toImage(width, height);
  final png = await image.toByteData(format: ui.ImageByteFormat.png);
  image.dispose();
  return png!.buffer.asUint8List();
}

// A 1-pixel image.
final _picture = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
);

class _Page extends PageSurface {
  _Page([this.title = 'Page']);
  @override
  final String title;
  int previews = 0;
  Uint8List picture = _picture;
  @override
  Future<PagePicture?> preview() async {
    previews++;
    return (jpeg: picture, password: false);
  }

  @override
  Widget get widget => const SizedBox();
  @override
  String get url => 'about:blank';
  @override
  Json? get context => null;
  @override
  Future<void> get ready => Future.value();
  @override
  Future<Json> present(Json command) async => {};
  @override
  void cancel(String commandId) {}
  @override
  void dispose() {}
}

void main() {
  testWidgets('tab memory reads only while on and redraws on a new figure', (
    tester,
  ) async {
    final pages = [_Page(), _Page()];
    final tabs = [
      for (final (i, page) in pages.indexed)
        WorkspaceTab(appId: 'browser', name: 'Tab $i', isBrowser: true)
          ..page = page,
    ];
    var reads = 0, first = 412 << 20;
    final memory = TabMemory((_) async {
      reads++;
      return (
        app: 180 << 20,
        pages: {
          pages[0]: (process: 7, bytes: first),
          pages[1]: (process: 8, bytes: 1536 << 20),
        },
      );
    }, () => pages);
    addTearDown(memory.dispose);
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SizedBox(
            height: 48,
            child: ValueListenableBuilder(
              valueListenable: memory,
              builder: (_, reading, _) => WorkspaceTabs(
                tabs: tabs,
                selected: tabs.first,
                onSelect: (_) {},
                onClose: (_) {},
                memory: reading,
              ),
            ),
          ),
        ),
      ),
    );
    await tester.pump(const Duration(seconds: 5));
    expect(reads, 0);

    memory.show(true);
    await tester.pump();
    await tester.pump();
    expect(reads, 1);
    expect(find.text('412 MB'), findsOneWidget);
    expect(find.text('1.5 GB'), findsOneWidget);

    var heard = 0;
    memory.addListener(() => heard++);
    await tester.pump(const Duration(seconds: 2));
    expect((reads, heard), (2, 0));

    first = 500 << 20;
    await tester.pump(const Duration(seconds: 2));
    expect((reads, heard), (3, 1));
    expect(find.text('500 MB'), findsOneWidget);

    memory.show(false);
    await tester.pump(const Duration(seconds: 6));
    expect(reads, 3);
    expect(find.textContaining(' MB'), findsNothing);
  });

  testWidgets('a hover card pictures a hidden tab and gives its memory', (
    tester,
  ) async {
    final shown = _Page('Shown'), hidden = _Page('Hidden');
    final tabs = [
      WorkspaceTab(appId: 'browser', isBrowser: true)..page = shown,
      WorkspaceTab(appId: 'browser', isBrowser: true)..page = hidden,
      WorkspaceTab(appId: 'browser', isBrowser: true)
        ..unloaded = const UnloadedPage(
          url: 'https://example.com',
          title: 'Unloaded',
        ),
      WorkspaceTab(appId: 'browser', isBrowser: true)
        ..unloaded = const UnloadedPage(
          url: 'https://example.org',
          title: 'Failed',
        )
        ..error = 'Could not load https://example.org again: offline',
    ];
    final f = Fixture();
    addTearDown(f.w.dispose);
    final folder = Directory.systemTemp.createTempSync('tab-pictures');
    addTearDown(() => folder.deleteSync(recursive: true));
    File('${folder.path}/${tabs[2].id}.jpg').writeAsBytesSync(_picture);
    final pictures = (await tester.runAsync(
      () => TabPictures.open(f.w, folder),
    ))!;
    addTearDown(pictures.dispose);
    final reading = (
      app: 180 << 20,
      pages: {
        shown: (process: 7, bytes: 100 << 20),
        hidden: (process: 8, bytes: 412 << 20),
      },
    );
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SizedBox(
            height: 48,
            child: WorkspaceTabs(
              tabs: tabs,
              selected: tabs.first,
              onSelect: (_) {},
              onClose: (_) {},
              hoverCard: (tab, onScreen) => TabPreview(
                tab: tab,
                shown: onScreen,
                pictures: pictures,
                read: () async => reading,
              ),
            ),
          ),
        ),
      ),
    );
    final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
    await mouse.addPointer(location: const Offset(1, 400));
    addTearDown(mouse.removePointer);
    Future<void> hover(String title) async {
      await mouse.moveTo(const Offset(1, 400));
      await tester.pump(const Duration(seconds: 1));
      await mouse.moveTo(tester.getCenter(find.text(title)));
      await tester.pump(const Duration(milliseconds: 600));
      await tester.pump(const Duration(milliseconds: 200));
      // A kept picture comes from disk, a step at a time.
      for (var i = 0; i < 5; i++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 10)),
        );
        await tester.pump();
      }
    }

    expect(hidden.previews, 0, reason: 'Nothing is captured before a hover.');
    await hover('Hidden');
    expect(hidden.previews, 1);
    expect(find.byType(Image), findsOneWidget);
    expect(
      find.text('Memory 412 MB · all pages 512 MB · Relay 180 MB'),
      findsOneWidget,
    );

    await hover('Shown');
    expect(
      imageCache.currentSize + imageCache.liveImageCount,
      0,
      reason: 'A closed card leaves no picture in the image cache.',
    );
    expect(shown.previews, 0, reason: 'A tab on screen needs no picture.');
    expect(
      find.text('Memory 100 MB · all pages 512 MB · Relay 180 MB'),
      findsOneWidget,
    );

    await hover('Unloaded');
    expect(
      find.text('Not loaded, to save memory; click to load it.'),
      findsOneWidget,
    );
    expect(find.byType(Image), findsOneWidget, reason: 'Its kept picture.');
    await hover('Failed');
    expect(find.byType(Image), findsNothing, reason: 'None was kept.');
    expect(
      find.text(
        'Could not load https://example.org again: offline\n$reloadRetryHint',
      ),
      findsOneWidget,
    );
  });

  testWidgets('a hover card shows a large picture, and no memory where none '
      'is read', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1600, 1000);
    addTearDown(tester.view.reset);
    final hidden = _Page('Hidden')
      ..picture = (await tester.runAsync(() => _png(1000, 500)))!;
    final tabs = [
      WorkspaceTab(appId: 'browser', isBrowser: true)..page = _Page('Shown'),
      WorkspaceTab(appId: 'browser', isBrowser: true)..page = hidden,
    ];
    final f = Fixture();
    addTearDown(f.w.dispose);
    final folder = Directory.systemTemp.createTempSync('tab-pictures');
    addTearDown(() => folder.deleteSync(recursive: true));
    final pictures = (await tester.runAsync(
      () => TabPictures.open(f.w, folder),
    ))!;
    addTearDown(pictures.dispose);
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SizedBox(
            height: 48,
            child: WorkspaceTabs(
              tabs: tabs,
              selected: tabs.first,
              onSelect: (_) {},
              onClose: (_) {},
              hoverCard: (tab, onScreen) => TabPreview(
                tab: tab,
                shown: onScreen,
                pictures: pictures,
                read: null,
              ),
            ),
          ),
        ),
      ),
    );
    final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
    await mouse.addPointer(location: const Offset(1, 400));
    addTearDown(mouse.removePointer);
    await mouse.moveTo(tester.getCenter(find.text('Hidden')));
    await tester.pump(const Duration(milliseconds: 600));
    await tester.pump(const Duration(milliseconds: 200));
    // The picture decodes outside the test's clock; a grey box shows till then.
    final decoded = find.byWidgetPredicate(
      (w) => w is RawImage && w.image != null,
    );
    for (var i = 0; i < 50 && decoded.evaluate().isEmpty; i++) {
      await tester.runAsync(
        () => Future<void>.delayed(const Duration(milliseconds: 10)),
      );
      await tester.pump();
    }
    final picture = tester.getRect(decoded);
    expect(
      picture.width / picture.height,
      closeTo(2, 0.02),
      reason: 'The picture, not the box.',
    );
    expect(picture.width, greaterThan(240));
    expect(picture.width, lessThanOrEqualTo(800), reason: 'Half the window.');
    expect(
      (const Offset(0, 0) & const Size(1600, 1000)).intersect(picture),
      picture,
      reason: 'Inside the window.',
    );
    expect(find.textContaining('Memory'), findsNothing);
  });

  testWidgets('RelayApp hides Show tab memory when tabMemory is null', (
    tester,
  ) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1200, 900);
    addTearDown(tester.view.reset);
    final f = Fixture();
    await tester.pumpWidget(RelayApp(workspace: f.w, saveDraft: (_) async {}));
    await tester.tap(find.byTooltip('Workspace menu'));
    await tester.pumpAndSettle();
    expect(find.text('Show tab memory'), findsNothing);
  });

  testWidgets('RelayApp shows tab memory controls and hover line when '
      'tabMemory is given', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1200, 900);
    addTearDown(tester.view.reset);
    final f = Fixture();
    final folder = Directory.systemTemp.createTempSync('tab-pictures-app');
    addTearDown(() => folder.deleteSync(recursive: true));
    final pictures = (await tester.runAsync(
      () => TabPictures.open(f.w, folder),
    ))!;

    final shown = _Page('Shown');
    final tab = WorkspaceTab(appId: 'browser', isBrowser: true)..page = shown;
    f.w.tabs.add(tab);
    f.w.active = tab;
    final memory = TabMemory(
      (_) async =>
          (app: 180 << 20, pages: {shown: (process: 7, bytes: 320 << 20)}),
      () => [for (final t in f.w.tabs) ?t.page],
    );
    await tester.pumpWidget(
      RelayApp(
        workspace: f.w,
        saveDraft: (_) async {},
        tabPictures: pictures,
        tabMemory: memory,
      ),
    );

    await tester.tap(find.byTooltip('Workspace menu'));
    await tester.pumpAndSettle();
    expect(find.text('Show tab memory'), findsOneWidget);
    await tester.tap(find.text('Show tab memory'));
    await tester.pump();
    await tester.pump();
    expect(memory.on, isTrue);
    expect(find.text('320 MB'), findsOneWidget);
    await tester.tapAt(const Offset(1, 400));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
    await mouse.addPointer(location: const Offset(1, 400));
    addTearDown(mouse.removePointer);
    await mouse.moveTo(
      tester.getCenter(
        find.descendant(
          of: find.byType(WorkspaceTabs),
          matching: find.text('Shown'),
        ),
      ),
    );
    await tester.pump(const Duration(milliseconds: 600));
    await tester.pump(const Duration(milliseconds: 200));
    expect(
      find.text('Memory 320 MB · all pages 320 MB · Relay 180 MB'),
      findsOneWidget,
    );
  });

  testWidgets('Show tab memory turns on with animations off', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1200, 900);
    addTearDown(tester.view.reset);
    tester.platformDispatcher.accessibilityFeaturesTestValue =
        const FakeAccessibilityFeatures(disableAnimations: true);
    addTearDown(tester.platformDispatcher.clearAccessibilityFeaturesTestValue);
    final f = Fixture();
    final memory = TabMemory(
      (_) async => (app: 180 << 20, pages: <PageSurface, PageMemory>{}),
      () => [for (final t in f.w.tabs) ?t.page],
    );
    await tester.pumpWidget(
      RelayApp(workspace: f.w, saveDraft: (_) async {}, tabMemory: memory),
    );

    await tester.tap(find.byTooltip('Workspace menu'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Show tab memory'));
    await tester.pump();
    await tester.pump();
    expect(memory.on, isTrue);
    await tester.pumpWidget(const SizedBox());
  });
}
