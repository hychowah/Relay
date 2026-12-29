// Browser tabs' downloads and images saved from the desktop chat:
// where each file goes, and the notice that says so. Each platform's web view
// only passes its downloads here.
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:path_provider/path_provider.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_wkwebview/webview_flutter_wkwebview.dart';

import '../relay_records.dart';
import 'android_downloads.dart';
import 'browser_route.dart';
import 'page_script.dart';
import 'routed_web_view.dart';
import 'windows_web_view.dart';

const _browserChannel = MethodChannel('app.relay/browser');
const _downloadsChannel = MethodChannel('app.relay/downloads');

/// Saves Browser downloads under a free name in Downloads. The window
/// reports progress and success or failure even if the tab closes. On the
/// desktop, Show reveals the saved file in Finder or Explorer.
class BrowserDownloads {
  BrowserDownloads(this._messenger, {this._folder = getDownloadsDirectory}) {
    // The Mac window reports downloads from startup, whichever tab they
    // came from.
    if (Platform.isMacOS) _downloadsChannel.setMethodCallHandler(_call);
  }

  final GlobalKey<ScaffoldMessengerState> _messenger;
  final Future<Directory?> Function() _folder;
  // Paths given to downloads still running: a second download of the same
  // name gets the next free one even before the first file exists.
  final _running = <String>{};

  /// Desktop only. Attaches after the navigation delegate. On macOS,
  /// setting another delegate replaces the download handling. On Windows,
  /// a VPN tab's names are looked up only by its proxy.
  Future<void> attach(WebViewController controller, BrowserRoute route) async {
    if (Platform.isMacOS) {
      final webKit = controller.platform as WebKitWebViewController;
      await _browserChannel.invokeMethod<void>(
        'downloads',
        webKit.webViewIdentifier,
      );
    } else if (Platform.isWindows) {
      await saveWindowsDownloads(
        controller.platform,
        start: (url, name) => start(url, name, route),
        ended: ended,
      );
    }
  }

  /// Android only. WebView reports downloads through the browser channel.
  /// [ask] asks the page about one that a `link` started; a frame's or a
  /// form's, which the page did not start, saves nothing.
  Future<void> saveAndroid(
    Map event,
    BrowserRoute route,
    Uri backend,
    PageAsk ask,
  ) async {
    Json? link;
    if (event['link'] == true) {
      link = await takePageDownload(event['url'] as String, ask);
      if (link == null) return;
    }
    if (event['unsupported'] == true) {
      _notice(
        const SnackBar(content: Text('Downloads need Android 10 or later.')),
      );
      return;
    }
    final name = _cleanName(androidDownloadName(event, link?['name']));
    _downloading(name);
    final saved = (event['url'] as String).startsWith('blob:')
        ? await savePageFileOnAndroid(link, name, event['mime'], ask)
        : await downloadOnAndroid(event, name, route, backend);
    _notice(
      saved == null
          ? _failed(name)
          : SnackBar(content: Text('Saved $saved to Downloads')),
    );
  }

  /// Desktop only. The file to save a download of [url], which the site names
  /// [suggested], to: a new file in the Downloads folder, held for it until
  /// [ended]. Null, with the failure notice, when [route]'s address rule
  /// refuses [url] or there is no Downloads folder.
  Future<String?> start(
    String url,
    String suggested, [
    BrowserRoute route = BrowserRoute.device,
  ]) async {
    final name = _cleanName(suggested);
    final scheme = Uri.tryParse(url)?.scheme;
    // blob: and data: downloads come from the page itself, not the network.
    final allowed = scheme == 'blob' || scheme == 'data'
        ? true
        : ['http', 'https'].contains(scheme) && await pageAllowed(url, route);
    if (!allowed) {
      _notice(_failed(name));
      return null;
    }
    return _begin(name);
  }

  /// Desktop only. Saves [bytes] as [name], under a free name with the same
  /// notices as a download.
  Future<void> save(String name, Future<Uint8List> Function() bytes) async {
    final path = await _begin(_cleanName(name));
    if (path == null) return;
    var saved = false;
    try {
      await File(path).writeAsBytes(await bytes(), flush: true);
      saved = true;
    } catch (_) {
      // The notice says it was not saved.
    }
    ended(path, saved: saved);
  }

  /// A new file for [name] in the Downloads folder, held until [ended]; null,
  /// with the failure notice, when there is no Downloads folder.
  Future<String?> _begin(String name) async {
    final folder = await _folder();
    if (folder == null) {
      _notice(_failed(name));
      return null;
    }
    final path = _freePath(folder.path, name);
    _running.add(path);
    _downloading(_base(path));
    return path;
  }

  /// The download that [start] gave [path] has ended, [saved] or not.
  void ended(String path, {required bool saved}) {
    final held = _running.remove(path);
    assert(held, 'No download was started at $path.');
    final name = _base(path);
    _notice(
      saved
          ? SnackBar(
              content: Text('Saved $name'),
              persist: false,
              action: SnackBarAction(
                label: 'Show',
                onPressed: () => _show(path),
              ),
            )
          : _failed(name),
    );
  }

  Future<Object?> _call(MethodCall call) async {
    final arguments = call.arguments as Map;
    switch (call.method) {
      case 'save':
        // The Mac viewer already has the file. No network request is made.
        return _begin(_cleanName(arguments['name'] as String));
      case 'start':
        return start(
          arguments['url'] as String,
          arguments['name'] as String,
          routeOfProfile(arguments['profile'] as String?),
        );
      case 'ended':
        ended(arguments['path'] as String, saved: arguments['saved'] == true);
    }
    return null;
  }

  void _downloading(String name) =>
      _notice(SnackBar(content: Text('Downloading $name…'), persist: true));

  SnackBar _failed(String name) =>
      SnackBar(content: Text("Couldn't download $name"));

  void _notice(SnackBar notice) {
    final messenger = _messenger.currentState;
    if (messenger == null) return;
    // Each notice replaces any shown or waiting, so a "Downloading" one that
    // stays until dismissed never sits in front of a later notice.
    messenger.clearSnackBars();
    messenger.showSnackBar(notice);
  }

  // The site names the file, so its name loses any folder and the
  // characters Windows or macOS do not allow in a file name.
  static String _cleanName(String suggested) {
    final last = suggested.split(RegExp(r'[/\\]')).last;
    final name = last.replaceAll(RegExp(r'[\x00-\x1f\x7f<>:"|?*]'), '_').trim();
    return name.isEmpty || name == '.' || name == '..' ? 'download' : name;
  }

  String _freePath(String folder, String name) {
    final dot = name.lastIndexOf('.');
    final stem = dot > 0 ? name.substring(0, dot) : name;
    final extension = dot > 0 ? name.substring(dot) : '';
    var path = '$folder${Platform.pathSeparator}$name';
    for (var n = 1; _running.contains(path) || File(path).existsSync(); n++) {
      path = '$folder${Platform.pathSeparator}$stem ($n)$extension';
    }
    return path;
  }

  static String _base(String path) => path.split(Platform.pathSeparator).last;

  static Future<void> _show(String path) => Platform.isWindows
      ? Process.run('explorer.exe', ['/select,$path'])
      : Process.run('open', ['-R', path]);
}
