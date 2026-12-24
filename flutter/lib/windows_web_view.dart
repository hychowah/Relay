// Desktop only (Windows). The official webview_flutter plugin has no Windows
// implementation. webview_all_windows renders WebView2 into a Flutter texture,
// so Relay's own overlays draw over pages, and it can veto main-frame
// navigations, which app pages need to open other sites in the system
// browser. Browser tabs check addresses after a page starts instead; see
// [checkWindowsPagesAfterStart]. It implements a fork
// of webview_flutter's platform interface, so this file maps the calls Relay
// makes through webview_flutter onto it; the rest of the app is unchanged.
import 'dart:async';
import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:webview_all_windows/webview_all_windows.dart' as win;
import 'package:webview_flutter_platform_interface/webview_flutter_platform_interface.dart';
import 'package:webview_platform_interface/webview_platform_interface.dart'
    as all;

import 'page_surface.dart' show noWebRtcScript;
import 'relay_keys.dart';
import 'rule_set.dart' show RequestType;
import 'tab_memory.dart' show PageMemory;

/// Makes webview_flutter use WebView2 on Windows, keeping its data (website
/// sign-ins, cookies, cache) in [dataFolder]. By default WebView2 keeps it
/// beside the program, which installing a new build replaces.
Future<void> registerWindowsWebView(String dataFolder) async {
  await win.WindowsWebViewController.ensureEnvironment(
    userDataPath: dataFolder,
  );
  _dataFolder = dataFolder;
  WebViewPlatform.instance = _WindowsPlatform();
}

String _dataFolder = '';

/// Desktop only (Windows). Creation params for a Browser page whose every load,
/// popups', downloads' and PDFs' included, goes to the HTTP proxy at [proxy]'s
/// host and port, loopback addresses too, and which has no WebRTC: nothing it
/// loads leaves over Windows' own network and no name is looked up here. These
/// pages share a WebView2 browser of their own, with its own data (sign-ins,
/// cookies) beside the folder [registerWindowsWebView] was given, started with
/// the first of them. All must name the same proxy; a page naming another
/// fails to start and loads nothing. "No WebRTC" holds because a page's new
/// windows load in the same view or in a new Relay tab made with these
/// params ([watchWindowsNewTabs]): a popup given a web view of its own would
/// run in this browser, through the proxy, but without the script that
/// removes WebRTC.
PlatformWebViewControllerCreationParams windowsProxiedPage(Uri proxy) =>
    _ProxiedPage(
      win.WindowsWebViewEnvironment(
        '$_dataFolder VPN',
        '--proxy-server=http://${proxy.host}:${proxy.port} '
            '--proxy-bypass-list=<-loopback>',
      ),
    );

class _ProxiedPage extends PlatformWebViewControllerCreationParams {
  const _ProxiedPage(this.environment);
  final win.WindowsWebViewEnvironment environment;
}

/// WebView2 loads [PlatformWebViewController.loadHtmlString] content as a
/// data: address; WKWebView and Android report it as about:blank, which is
/// what Relay's pages expect (the Browser's address rule allows only that).
/// Chromium blocks pages from opening a data: address in the main frame.
String _shown(String url) => url.startsWith('data:') ? 'about:blank' : url;

String _host(String url) => Uri.tryParse(url)?.host ?? '';

const _blockedPage =
    '<!doctype html><title>Blocked</title><body style="font:16px system-ui;'
    'padding:40px;color:#888">Relay blocked that address in this tab.</body>';

T _same<T extends Enum>(List<T> values, Enum value, T fallback) {
  for (final candidate in values) {
    if (candidate.name == value.name) return candidate;
  }
  return fallback;
}

/// Desktop only (Windows). Saves the downloads of [controller]'s page to the
/// files [start] picks and reports each one's end to [ended]; web views not
/// given this keep downloads off. A running download keeps its web view
/// alive, so closing its tab does not stop it.
Future<void> saveWindowsDownloads(
  PlatformWebViewController controller, {
  required Future<String?> Function(String url, String name) start,
  required void Function(String path, {required bool saved}) ended,
}) async {
  final inner = (controller as _Controller).inner;
  await inner.setDownloadsEnabled(true);
  await inner.setDownloadDelegate(
    all.WebViewDownloadDelegate(
      onDownloadRequest: (request) async {
        final path = await start(
          request.url,
          request.suggestedFilename ??
              all.webViewDownloadSuggestedFilename(
                url: request.url,
                contentDisposition: request.contentDisposition,
              ),
        );
        if (path == null) return const all.WebViewDownloadDecision.cancel();
        _downloading[(inner, request.id)] = path;
        return all.WebViewDownloadDecision.saveToFile(path);
      },
      onDownloadResult: (result) {
        final path = _downloading.remove((inner, result.id));
        if (path == null) return;
        ended(
          path,
          saved: result.status == all.WebViewDownloadStatus.completed,
        );
      },
    ),
  );
}

/// Desktop only (Windows). Hands [open] each page a person asks
/// [controller]'s page to open in a new tab: a `target=_blank` link or a
/// `window.open` without a size, a Ctrl-click or middle-click on a link, or
/// the link menu's "Open link in new tab". [show] follows the Mac's rule:
/// false for the menu, and for a Ctrl-click or middle-click without Shift.
/// Sized windows, and windows a page opens without a click, still load in
/// the same view.
Future<void> watchWindowsNewTabs(
  PlatformWebViewController controller,
  void Function(String url, {required bool show, required bool link}) open,
) => (controller as _Controller).inner.setNewTabHandler(
  (url, show, link) => open(url, show: show, link: link),
);

/// Desktop only (Windows). While [on], a person's plain click on a link that
/// leaves the page reaches each page's [watchWindowsNewTabs] handler as a
/// shown new tab marked link, as address switching asks; forms, scripts and redirects
/// stay in the page (Webview::SetLinksOpenTabs in the plugin's webview.h).
Future<void> setWindowsLinksOpenTabs(bool on) =>
    win.WindowsWebViewController.setLinksOpenTabs(on);

/// Desktop only (Windows). Whether [controller]'s page plays sound in any
/// frame, as WebView2 sees it; null where WebView2 cannot tell.
Future<bool?> windowsPlayingAudio(PlatformWebViewController controller) =>
    (controller as _Controller).inner.isPlayingAudio();

/// Desktop only (Windows). The visible part of [controller]'s page as a JPEG
/// at most [width] pixels wide, never scaled up, at [quality] (1 to 100);
/// null when WebView2 gives none.
Future<Uint8List?> windowsPageJpeg(
  PlatformWebViewController controller, {
  required int width,
  required int quality,
}) => (controller as _Controller).inner.capturePicture(
  width: width,
  quality: quality,
);

/// Desktop only (Windows). Reads Relay's memory and each page's renderer
/// process memory in one native call; a page without a running renderer is
/// left out.
Future<({int app, Map<PlatformWebViewController, PageMemory> pages})>
windowsReadMemory(Iterable<PlatformWebViewController> controllers) async {
  final byInner = {
    for (final controller in controllers)
      if (controller is _Controller) controller.inner: controller,
  };
  final reading = await win.WindowsWebViewController.readMemory(byInner.keys);
  return (
    app: reading.app,
    pages: {
      for (final MapEntry(:key, :value) in reading.views.entries)
        ?byInner[key]: value,
    },
  );
}

/// Desktop only (Windows). WebView2 shows a page's fullscreen element, such
/// as a video, filling the web view, as page_fullscreen.js does on the Mac.
/// [changed] hears each start and end.
Future<void> watchWindowsFullScreen(
  PlatformWebViewController controller,
  void Function(bool on) changed,
) => (controller as _Controller).inner.setFullscreenDelegate(
  all.WebViewFullscreenDelegate(
    onEnter: (_) => changed(true),
    onExit: () => changed(false),
  ),
);

/// Desktop only (Windows). Checks the addresses of [controller]'s pages once
/// each starts, not before: the package stops each load to ask and then
/// starts it again as a plain address, which drops server redirects (such as
/// Google's sign-in link), the data of form posts and the Referer. A refused
/// page may show for a moment until the blocked page replaces it; nothing
/// from it reaches the app. Call it before the navigation delegate is set.
void checkWindowsPagesAfterStart(PlatformWebViewController controller) =>
    (controller as _Controller)._afterStart = true;

/// Desktop only (Windows). Stops each page load of [controller] that
/// [stops] names before its request leaves, as a refused page load
/// ([filterWindowsRequests]) is: the tab keeps its page. Every Browser page
/// has that filter, which its ad blocker attaches.
void stopWindowsPageLoads(
  PlatformWebViewController controller,
  bool Function(Uri page) stops,
) => (controller as _Controller)._stopsPage = stops;

/// Desktop only (Windows). Refuses each http(s) request of [controller]'s
/// pages that [refuses] names, given what it loads, when WebView2 tells, and
/// the address of the page it is for, and each page load (a main-frame
/// document, which Relay's copy of the package marks by the main frame's
/// NavigationStarting) that [refusesPage] names: the tab keeps its page.
/// [newPage]
/// hears each page start, before the app's check of its address. A request
/// the package cannot pass to Dart, or answers itself (more than 64
/// waiting, a timeout, an address it cannot read), loads unfiltered:
/// Relay's copy of the package, in flutter/packages, blocks only a refusal
/// marked as [_refusal] marks it.
Future<void> filterWindowsRequests(
  PlatformWebViewController controller, {
  required bool Function(Uri request, RequestType? type, Uri page) refuses,
  required bool Function(Uri page) refusesPage,
  required void Function(Uri page) newPage,
}) async {
  final windows = controller as _Controller;
  windows
    .._newPage = newPage
    .._refuses = refuses
    .._refusesPage = refusesPage;
  await windows._watchRequests();
}

/// Desktop only (Windows). The addresses in the back-forward list of
/// [controller]'s page, and which one it shows, for
/// [reopenWindowsBackForwardList]; null when it shows no web page.
Future<Uint8List?> windowsBackForwardList(
  PlatformWebViewController controller,
) async {
  final list = await (controller as _Controller).inner.getNavigationHistory();
  final urls = <String>[];
  var current = -1;
  for (final (index, item) in list.items.indexed) {
    final web = item.url.startsWith(RegExp('https?://'));
    // An address loaded where it already shows would make no entry of its own.
    if (web && item.url != urls.lastOrNull) urls.add(item.url);
    if (index == list.currentIndex && web) current = urls.length - 1;
  }
  return current < 0
      ? null
      : utf8.encode(jsonEncode({'urls': urls, 'current': current}));
}

/// Desktop only (Windows). Gives [controller], which has loaded nothing yet,
/// the [list] that [windowsBackForwardList] made and starts loading its
/// current page; false or an error when it could not.
///
/// WebView2 cannot take a list, so this loads each address in turn, which
/// Relay answers itself with an empty page, some 10 ms each: nothing leaves
/// for the sites, and the app hears of no page before the current one. Back
/// and Forward later load the real pages.
Future<bool> reopenWindowsBackForwardList(
  PlatformWebViewController controller,
  Uint8List list,
) async {
  final {'urls': List<dynamic> urls, 'current': int current} =
      jsonDecode(utf8.decode(list)) as Map<String, dynamic>;
  await (controller as _Controller)._rebuildList(urls.cast(), current);
  return true;
}

/// A back-forward list while [_Controller._rebuildList] rebuilds it. Its
/// delegate takes the place of the app's, which so hears of no empty page.
class _Rebuild {
  final delegate = win.WindowsNavigationDelegate(
    const all.PlatformNavigationDelegateCreationParams(),
  );
  // Ends the step under way.
  Completer<void> _arrived = Completer();
  // The address a step within one document goes to, which finishes no page.
  // Parsed, since Dart and WebView2 write some characters differently.
  Uri? _inPage;

  Future<void> listen() => Future.wait([
    delegate.setOnPageFinished((_) {
      if (_inPage == null) _arrive();
    }),
    delegate.setOnUrlChange((change) {
      if (_inPage != null && Uri.tryParse(change.url ?? '') == _inPage) {
        _arrive();
      }
    }),
  ]);

  Future<void> step(String? inPage, Future<void> Function() load) async {
    _inPage = inPage == null ? null : Uri.parse(inPage);
    _arrived = Completer();
    await load();
    await _arrived.future;
  }

  void _arrive() {
    if (!_arrived.isCompleted) _arrived.complete();
  }
}

/// Desktop only (Windows). Runs [source] at the start of every later
/// document of [controller]'s pages, in each frame; the returned function
/// stops that.
Future<void Function()> addWindowsDocumentScript(
  PlatformWebViewController controller,
  String source,
) async {
  final inner = (controller as _Controller).inner;
  final id = await inner.addUserScript(
    all.WebViewUserScript(source: source, forMainFrameOnly: false),
  );
  return () => unawaited(inner.removeUserScript(id));
}

// The header marks the refusal for the package's native side.
final _refusal = _refused(403);
// A page load answered "no content" leaves the page before in place.
final _pageRefusal = _refused(204);
// What a rebuilt list's pages are until they are gone back to. Not stored, so
// going back asks the site.
final _emptyPage = all.WebViewRequestDecision.respond(
  all.WebViewResourceResponse.bytes(
    utf8.encode('<!doctype html>'),
    mimeType: 'text/html',
    statusCode: 200,
    headers: const {
      'x-relay-refused': '1',
      'Content-Type': 'text/html',
      'Cache-Control': 'no-store',
    },
  ),
);
// WebView2's COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED.
const _connectionAborted = 9;

all.WebViewRequestDecision _refused(int status) =>
    all.WebViewRequestDecision.respond(
      all.WebViewResourceResponse.bytes(
        Uint8List(0),
        mimeType: 'text/plain',
        statusCode: status,
        headers: const {'x-relay-refused': '1'},
      ),
    );

// WebView2 says what a request loads only through its headers: the
// Sec-Fetch-Dest it sends, when it sends one, else the Accept.
enum _RequestKind {
  document(null),
  frame(RequestType.frame),
  script(RequestType.script),
  image(RequestType.image),
  stylesheet(RequestType.stylesheet),
  font(RequestType.font),
  media(RequestType.media),
  xhr(RequestType.xhr),
  websocket(RequestType.websocket);

  const _RequestKind(this.type);
  final RequestType? type;
}

_RequestKind? _requestType(Map<String, String> headers) {
  String? header(String name) => headers.entries
      .where((entry) => entry.key.toLowerCase() == name)
      .firstOrNull
      ?.value
      .toLowerCase();
  final destination = header('sec-fetch-dest');
  if (destination != null) {
    return switch (destination) {
      'document' => _RequestKind.document,
      'iframe' || 'frame' => _RequestKind.frame,
      'script' || 'worker' || 'sharedworker' => _RequestKind.script,
      'image' => _RequestKind.image,
      'style' => _RequestKind.stylesheet,
      'font' => _RequestKind.font,
      'audio' || 'video' || 'track' => _RequestKind.media,
      'empty' => _RequestKind.xhr,
      'websocket' => _RequestKind.websocket,
      _ => null,
    };
  }
  if (header('upgrade') == 'websocket') return _RequestKind.websocket;
  final accept = header('accept') ?? '';
  // A page or frame document asks for HTML first.
  if (accept.startsWith('text/html')) return _RequestKind.document;
  if (accept.startsWith('image/')) return _RequestKind.image;
  if (accept.startsWith('text/css')) return _RequestKind.stylesheet;
  return null;
}

/// Desktop only (Windows). Ends the page's fullscreen, if it shows one.
Future<void> exitWindowsFullScreen(PlatformWebViewController controller) =>
    (controller as _Controller).inner.exitFullscreen();

// Relay's own keys ([RelayKey]), which a page with the keyboard would keep:
// WebView2 takes a page's keys in its own process, out of Flutter's reach. By
// Windows virtual-key code pressed with Ctrl, and whether Shift is held.
final _relayKeys = {
  for (final relayKey in RelayKey.values)
    for (final key in relayKey.keys) (_virtualKey(key.$2), relayKey.shift): key,
};

// WebView2 owns the keyboard while a page is focused. Forward both edges
// of a number chord so the shell can draw the hold before its release.
final _pageNumbers = StreamController<(int, int)>.broadcast(sync: true);
Stream<(int, int)> get windowsPageNumbers => _pageNumbers.stream;

int _virtualKey(LogicalKeyboardKey key) =>
    kWindowsToLogicalKey.entries.firstWhere((entry) => entry.value == key).key;

/// Hands Relay's keyboard handlers a key a page kept ([_relayKeys]), with
/// Ctrl and, if [shift], Shift held, as Flutter's own keyboard would: each
/// key down, then up in reverse order. A key Flutter already counts as held
/// stays as it is.
void _replay(
  (PhysicalKeyboardKey, LogicalKeyboardKey) key, {
  required bool shift,
}) {
  final keyboard = HardwareKeyboard.instance;
  final pressed = [
    (PhysicalKeyboardKey.controlLeft, LogicalKeyboardKey.controlLeft),
    if (shift) (PhysicalKeyboardKey.shiftLeft, LogicalKeyboardKey.shiftLeft),
    key,
  ].where((key) => !keyboard.physicalKeysPressed.contains(key.$1)).toList();
  for (final (physicalKey, logicalKey) in pressed) {
    keyboard.handleKeyEvent(
      KeyDownEvent(
        physicalKey: physicalKey,
        logicalKey: logicalKey,
        timeStamp: Duration.zero,
      ),
    );
  }
  for (final (physicalKey, logicalKey) in pressed.reversed) {
    keyboard.handleKeyEvent(
      KeyUpEvent(
        physicalKey: physicalKey,
        logicalKey: logicalKey,
        timeStamp: Duration.zero,
      ),
    );
  }
}

// Each running download's file, by its web view and the id the package
// numbers per web view. The key holds the web view: the package disposes a
// web view nothing refers to, and that cancels its downloads.
final _downloading = <(win.WindowsWebViewController, String), String>{};

class _WindowsPlatform extends WebViewPlatform {
  @override
  PlatformWebViewController createPlatformWebViewController(
    PlatformWebViewControllerCreationParams params,
  ) => _Controller(params);

  @override
  PlatformNavigationDelegate createPlatformNavigationDelegate(
    PlatformNavigationDelegateCreationParams params,
  ) => _NavigationDelegate(params);

  @override
  PlatformWebViewWidget createPlatformWebViewWidget(
    PlatformWebViewWidgetCreationParams params,
  ) => _Widget(params);
}

class _Controller extends PlatformWebViewController {
  // App and report pages save nothing; [saveWindowsDownloads] turns
  // downloads on for a Browser page.
  _Controller(super.params)
    : inner = win.WindowsWebViewController(
        win.WindowsWebViewControllerCreationParams(
          downloadsEnabled: false,
          environment: params is _ProxiedPage ? params.environment : null,
        ),
      ),
      super.implementation() {
    // A web view that fails to start reports it through the page's own calls.
    inner.setHostKeyHandler(_relayKeys.keys, (key, shift, heldMs) {
      if (_relayKeys[(key, shift)] case final relayKey?) {
        final number = RelayKey.tabNumber.keys.indexOf(relayKey);
        if (number >= 0) {
          _pageNumbers.add((number, heldMs));
        } else if (heldMs == -1) {
          _replay(relayKey, shift: shift);
        }
      }
    }).ignore();
  }

  final win.WindowsWebViewController inner;
  // A proxied page loads nothing until WebRTC is gone ([noWebRtcScript]).
  Future<void>? _webRtcGone;
  // Set by [loadHtmlString] until its page asks to load; see [_shown].
  bool _ownHtml = false;
  bool _afterStart = false;
  // The address of the page its requests are for, known from the page's
  // first event on, and who hears it change ([filterWindowsRequests]).
  String _pageUrl = '';
  void Function(Uri page)? _newPage;
  bool Function(Uri page)? _stopsPage, _refusesPage;
  bool Function(Uri request, RequestType? type, Uri page)? _refuses;
  Future<void>? _watching;
  _NavigationDelegate? _delegate;
  _Rebuild? _rebuild;
  // The last address the app's check allowed, and how many times a refused
  // page or another site has replaced the page.
  String _checkedUrl = '';
  int _moves = 0;
  // When [filterWindowsRequests] last refused a page load. WebView2 ends
  // each with a main-frame "connection aborted" (the package holds it back
  // 100 ms), which is no failure of the page that stays.
  DateTime? _pageRefusedAt;

  // The package lets the first load after Back, Forward or Reload through
  // without asking, and keeps that pass until a new document starts, which a
  // same-document move never does; a later load to any address can then use
  // it. So [_NavigationDelegate] asks the app's check again for every address
  // a page reaches; with [checkWindowsPagesAfterStart] that is the only check.
  // Page events and channel messages go through [_events] in
  // order, so nothing from a page reaches the app before its address passes;
  // while [_blocked], nothing reaches it at all. No step awaits the app's own
  // handlers, so a handler may wait for [_events] itself.
  Future<void> _events = Future.value();
  bool _blocked = false;
  // While blocked, later events of the same page are dropped without asking
  // again: an app page's check opens other sites in the system browser.
  String? _blockedUrl;

  /// Asks [_answer] about each http(s) request, from the first call on.
  Future<void> _watchRequests() => _watching ??= inner.setRequestDelegate(
    all.WebViewRequestDelegate(
      urlPatterns: const ['http://*', 'https://*'],
      onRequest: _answer,
    ),
  );

  all.WebViewRequestDecision _answer(all.WebViewResourceRequest request) {
    final main = request.isForMainFrame == true;
    if (_rebuild != null) return main ? _emptyPage : _refusal;
    if (main) {
      if (!(_stopsPage?.call(request.uri) ?? false) &&
          !(_refusesPage?.call(request.uri) ?? false)) {
        return const all.WebViewRequestDecision.allow();
      }
      _pageRefusedAt = DateTime.now();
      return _pageRefusal;
    }
    final page = Uri.tryParse(_pageUrl);
    final type = _requestType(request.headers);
    return page != null &&
            type != _RequestKind.document &&
            (_refuses?.call(request.uri, type?.type, page) ?? false)
        ? _refusal
        : const all.WebViewRequestDecision.allow();
  }

  /// See [reopenWindowsBackForwardList].
  Future<void> _rebuildList(List<String> urls, int current) async {
    await _watchRequests();
    final rebuild = _rebuild = _Rebuild();
    // The entry whose load made each entry's document: a #fragment of the
    // address before stays in that document.
    final documents = <int>[];
    for (final (index, url) in urls.indexed) {
      final uri = Uri.parse(url);
      documents.add(
        index > 0 &&
                uri.hasFragment &&
                uri.removeFragment() ==
                    Uri.parse(urls[index - 1]).removeFragment()
            ? documents.last
            : index,
      );
    }
    Future<void> step(String? inPage, Future<void> Function() load) async {
      if (_rebuild == rebuild) await rebuild.step(inPage, load);
      if (_rebuild != rebuild) throw StateError('Another page was loaded.');
    }

    try {
      await rebuild.listen();
      await inner.setPlatformNavigationDelegate(rebuild.delegate);
      await Future(() async {
        for (final (index, url) in urls.indexed) {
          await step(
            documents[index] == index ? null : url,
            () => _loadAddress(LoadRequestParams(uri: Uri.parse(url))),
          );
        }
        if (current < urls.length - 1) {
          await step(
            documents[current] == documents.last ? urls[current] : null,
            () => inner.goToHistoryIndex(current),
          );
        }
      }).timeout(const Duration(seconds: 5));
    } finally {
      if (_delegate case final app?) {
        await inner.setPlatformNavigationDelegate(app.inner);
      }
      _rebuild = null;
    }
    await inner.reload();
  }

  void _then(FutureOr<void> Function() step) {
    _events = _events
        .then((_) => step())
        .catchError(
          (Object error, StackTrace stack) =>
              Zone.current.handleUncaughtError(error, stack),
        );
  }

  @override
  Future<void> loadRequest(LoadRequestParams params) {
    // Another load, such as the closed tab's empty page, ends a rebuild.
    _rebuild = null;
    return _loadAddress(params);
  }

  Future<void> _loadAddress(LoadRequestParams params) => _load(
    () => inner.loadRequest(
      all.LoadRequestParams(
        uri: params.uri,
        method: _same(
          all.LoadRequestMethod.values,
          params.method,
          all.LoadRequestMethod.get,
        ),
        headers: params.headers,
        body: params.body,
      ),
    ),
  );

  @override
  Future<void> loadHtmlString(String html, {String? baseUrl}) {
    _ownHtml = true;
    return _load(() => inner.loadHtmlString(html, baseUrl: baseUrl));
  }

  Future<void> _load(Future<void> Function() load) async {
    if (params is _ProxiedPage) {
      await (_webRtcGone ??= inner.addUserScript(
        const all.WebViewUserScript(
          source: noWebRtcScript,
          forMainFrameOnly: false,
        ),
      ));
    }
    await load();
  }

  @override
  Future<String?> currentUrl() async {
    final url = await inner.currentUrl();
    return url == null ? null : _shown(url);
  }

  @override
  Future<bool> canGoBack() => inner.canGoBack();
  @override
  Future<bool> canGoForward() => inner.canGoForward();
  @override
  Future<void> goBack() => inner.goBack();
  @override
  Future<void> goForward() => inner.goForward();
  @override
  Future<void> reload() => inner.reload();

  @override
  Future<void> runJavaScript(String javaScript) =>
      inner.runJavaScript(javaScript);
  @override
  Future<Object> runJavaScriptReturningResult(String javaScript) async {
    await _events;
    if (_blocked) throw StateError('Relay blocked this page.');
    final sent = _checkedUrl, moves = _moves;
    final result = await inner.runJavaScriptReturningResult(javaScript);
    if (!_afterStart) return result;
    // The package reports a page's start after the page has replaced the one
    // before, so the script may have run in a page not checked yet, which a
    // page allowed since (the blocked page, say) may have replaced again.
    // Only an answer from the site checked when it was sent is passed on.
    await _events;
    if (_blocked) throw StateError('Relay blocked this page.');
    if (_moves != moves ||
        _host(await inner.currentUrl() ?? '') != _host(sent)) {
      throw StateError('The page changed while it was read.');
    }
    return result;
  }

  @override
  Future<void> addJavaScriptChannel(JavaScriptChannelParams params) =>
      inner.addJavaScriptChannel(
        all.JavaScriptChannelParams(
          name: params.name,
          onMessageReceived: (message) => _then(() {
            if (_blocked || _rebuild != null) return;
            params.onMessageReceived(
              JavaScriptMessage(message: message.message),
            );
          }),
        ),
      );
  @override
  Future<void> removeJavaScriptChannel(String name) =>
      inner.removeJavaScriptChannel(name);

  @override
  Future<void> setJavaScriptMode(JavaScriptMode mode) =>
      inner.setJavaScriptMode(
        _same(all.JavaScriptMode.values, mode, all.JavaScriptMode.unrestricted),
      );
  @override
  Future<void> setUserAgent(String? userAgent) => inner.setUserAgent(userAgent);
  @override
  Future<String?> getUserAgent() => inner.getUserAgent();

  @override
  Future<void> setPlatformNavigationDelegate(
    PlatformNavigationDelegate handler,
  ) async {
    final delegate = handler as _NavigationDelegate;
    delegate._controller = this;
    _delegate = delegate;
    // The package turns its check on only if it is set before the delegate
    // reaches the package's controller.
    final check = delegate._check;
    if (check != null && !_afterStart) await delegate._checkFirst(check);
    await inner.setPlatformNavigationDelegate(delegate.inner);
  }

  @override
  Future<void> setOnJavaScriptAlertDialog(
    Future<void> Function(JavaScriptAlertDialogRequest request)
    onJavaScriptAlertDialog,
  ) => inner.setOnJavaScriptAlertDialog(
    (request) => onJavaScriptAlertDialog(
      JavaScriptAlertDialogRequest(message: request.message, url: request.url),
    ),
  );

  @override
  Future<void> setOnJavaScriptConfirmDialog(
    Future<bool> Function(JavaScriptConfirmDialogRequest request)
    onJavaScriptConfirmDialog,
  ) => inner.setOnJavaScriptConfirmDialog(
    (request) => onJavaScriptConfirmDialog(
      JavaScriptConfirmDialogRequest(
        message: request.message,
        url: request.url,
      ),
    ),
  );
}

class _NavigationDelegate extends PlatformNavigationDelegate {
  _NavigationDelegate(super.params) : super.implementation();

  final inner = win.WindowsNavigationDelegate(
    const all.PlatformNavigationDelegateCreationParams(),
  );
  _Controller? _controller;
  NavigationRequestCallback? _check;
  PageEventCallback? _started, _finished;
  UrlChangeCallback? _urlChanged;
  bool _listening = false;
  // WebView2 ends a failed main-frame load on its own error page. Its error
  // comes before the load's "finished" (webview.cc), so that "finished",
  // which is no page the app may read, is dropped; the next page's start
  // clears this. Both are noted as they arrive, ahead of [_page]'s queue.
  // An aborted connection is the exception: its error comes 100 ms after
  // "finished" (kept apart from a download), so that error page reaches the
  // app as a page, and the load's own error may come too late to name it.
  bool _failed = false;

  /// Page events are always taken from the package, so that every address a
  /// page reaches is checked again (see [_Controller._events]); they are
  /// passed on only to the callbacks the app set.
  Future<void> _listen() {
    if (_listening) return Future.value();
    _listening = true;
    return Future.wait([
      inner.setOnPageStarted((url) {
        _failed = false;
        _controller?._pageUrl = url;
        if (Uri.tryParse(url) case final page?) {
          _controller?._newPage?.call(page);
        }
        _page(url, () => _started?.call(_shown(url)));
      }),
      inner.setOnPageFinished((url) {
        final failed = _failed;
        _page(url, () {
          if (!failed) _finished?.call(_shown(url));
        });
      }),
      inner.setOnUrlChange((change) {
        final url = change.url;
        if (url != null) _controller?._pageUrl = url;
        _page(url ?? '', () {
          _urlChanged?.call(UrlChange(url: url == null ? null : _shown(url)));
        });
      }),
    ]);
  }

  Future<bool> _allowed(String url) async {
    final check = _check;
    if (check == null ||
        url.isEmpty ||
        url == 'about:blank' ||
        url.startsWith('data:')) {
      return true;
    }
    final request = NavigationRequest(url: url, isMainFrame: true);
    return await check(request) == NavigationDecision.navigate;
  }

  void _page(String url, void Function() event) {
    final controller = _controller;
    if (controller == null) return event();
    controller._then(() async {
      if (controller._blocked && url == controller._blockedUrl) return;
      if (await _allowed(url)) {
        controller._blocked = false;
        if (_host(url) != _host(controller._checkedUrl)) controller._moves++;
        controller._checkedUrl = url;
        event();
      } else {
        controller._blocked = true;
        controller._moves++;
        controller._blockedUrl = url;
        unawaited(controller.loadHtmlString(_blockedPage));
      }
    });
  }

  @override
  Future<void> setOnNavigationRequest(
    NavigationRequestCallback onNavigationRequest,
  ) {
    _check = onNavigationRequest;
    return _listen();
  }

  /// Lets the package stop each main-frame load until [check] allows it.
  Future<void> _checkFirst(NavigationRequestCallback check) =>
      inner.setOnNavigationRequest((request) async {
        // Only the page Relay itself asked for may load as a data: address.
        if (request.isMainFrame && request.url.startsWith('data:')) {
          final own = _controller?._ownHtml ?? false;
          _controller?._ownHtml = false;
          return own
              ? all.NavigationDecision.navigate
              : all.NavigationDecision.prevent;
        }
        // The package starts an allowed load again. Started at once, a
        // server redirect is dropped and the page stays as it was; 50 ms is
        // enough on a loopback server, not always on the internet.
        final gap = Future<void>.delayed(const Duration(milliseconds: 50));
        final decision = await check(
          NavigationRequest(url: request.url, isMainFrame: request.isMainFrame),
        );
        await gap;
        return _same(
          all.NavigationDecision.values,
          decision,
          all.NavigationDecision.prevent,
        );
      });

  @override
  Future<void> setOnPageStarted(PageEventCallback onPageStarted) {
    _started = onPageStarted;
    return _listen();
  }

  @override
  Future<void> setOnPageFinished(PageEventCallback onPageFinished) {
    _finished = onPageFinished;
    return _listen();
  }

  @override
  Future<void> setOnProgress(ProgressCallback onProgress) =>
      inner.setOnProgress(onProgress);

  @override
  Future<void> setOnWebResourceError(
    WebResourceErrorCallback onWebResourceError,
  ) => inner.setOnWebResourceError((error) {
    final controller = _controller;
    if ((error.isForMainFrame ?? false) &&
        error.errorCode == _connectionAborted &&
        controller != null &&
        DateTime.now().difference(controller._pageRefusedAt ?? DateTime(0)) <
            const Duration(seconds: 1)) {
      return;
    }
    if (error.isForMainFrame ?? false) _failed = true;
    onWebResourceError(
      WebResourceError(
        errorCode: error.errorCode,
        description: error.description,
        errorType: error.errorType == null
            ? null
            : _same(
                WebResourceErrorType.values,
                error.errorType!,
                WebResourceErrorType.unknown,
              ),
        isForMainFrame: error.isForMainFrame,
        url: error.url == null ? null : _shown(error.url!),
      ),
    );
  });

  @override
  Future<void> setOnUrlChange(UrlChangeCallback onUrlChange) {
    _urlChanged = onUrlChange;
    return _listen();
  }
}

class _Widget extends PlatformWebViewWidget {
  _Widget(super.params) : super.implementation();

  @override
  Widget build(BuildContext context) => win.WindowsWebViewWidget(
    all.PlatformWebViewWidgetCreationParams(
      key: params.key,
      controller: (params.controller as _Controller).inner,
    ),
  ).build(context);
}
