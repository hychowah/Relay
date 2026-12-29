import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_wkwebview/webview_flutter_wkwebview.dart';
import 'package:uuid/uuid.dart';

import 'android_downloads.dart';
import 'android_file_chooser.dart';
import 'android_page_scroll.dart';
import 'android_page_touches.dart';
import 'android_popups.dart';
import 'android_vpn.dart';
import 'back_forward_list.dart';
import 'browser_ad_block.dart';
import 'browser_route.dart';
import 'browser_comment.dart';
import 'browser_downloads.dart';
import 'browser_transcript.dart';
import 'highlight_menu.dart';
import 'links.dart';
import 'page_cue.dart';
import 'page_fullscreen.dart';
import 'page_image_copy.dart';
import 'page_keyboard.dart';
import 'page_load_trace.dart';
import 'page_memory.dart';
import 'page_picture.dart';
import 'page_script.dart';
import 'page_surface.dart';
import 'page_trace.dart';
import '../relay_api.dart';
import 'routed_web_view.dart';
import 'site_icon.dart';
import 'tab_fetch.dart';
import '../tab_files.dart';
import 'windows_web_view.dart';
import '../workspace_style.dart';

// WebView2 (Windows) shows Relay's own HTML at a data: address where other
// web views use about:blank; websites cannot open data: in the main frame.
// `password` marks a page the tab search never shares with Relay; see
// assets/page_password.js, the [hasPassword] script. On the desktop [images]
// lists the page's images (assets/page_images.js); a list that fails is left
// out rather than failing the read.
String _readPage(String hasPassword, String? images) =>
    '''JSON.stringify({url:location.protocol==='data:'?'about:blank':location.href,title:document.title,
 selection:window.__relaySelection||window.getSelection()?.toString().slice(0,4000)||'',
 text:document.body?.innerText.slice(0,24000)||'',
 links:[...document.querySelectorAll('a[href]')].filter(a=>a.getClientRects().length).slice(0,60).map(a=>({text:a.innerText.slice(0,500),url:a.href.slice(0,2000)})),
 capturedAt:new Date().toISOString(),...(($hasPassword)()?{password:true}:{}),
 ${images == null ? '' : "...(()=>{try{return{images:($images)('list')}}catch(e){return{}}})()"}})''';
// A drag changes the selection many times, and each report redraws the
// whole workspace; Relay hears once it settles, as from the PDF viewer.
// A selection that empties while the page lacks focus is kept for the next
// message; the Mac window keeps WebKit's own (keepSelectionWithoutKeyboard).
const _observePage =
    '''(()=>{if(window.__relayObserved)return;window.__relayObserved=true;
 let timer,settle;const notify=()=>{clearTimeout(timer);timer=setTimeout(()=>RelayBrowser.postMessage('interaction'),80)};
 const selection=()=>window.getSelection()?.toString().slice(0,4000)||'';
 document.addEventListener('selectionchange',()=>{
   clearTimeout(settle);
   settle=setTimeout(()=>{
     const text=selection();
     if(text || document.hasFocus()) window.__relaySelection=text;
     RelayBrowser.postMessage('selection:'+(window.__relaySelection||''));
   },150);
 },true);
 for(const type of ['pointerdown','keydown'])document.addEventListener(type,()=>{
   window.__relaySelection='';notify();
 },true);
 let title=document.title;
 new MutationObserver(()=>{if(document.title!==title){title=document.title;RelayBrowser.postMessage('title:'+title)}})
   .observe(document.head||document.documentElement,{childList:true,subtree:true,characterData:true});
})()''';

// Some sites serve a basic interface to WKWebView unless it identifies the
// Safari version. Preserve WebKit's own platform and engine tokens.
String? safariUserAgent(String? webKitAgent, String? safariVersion) {
  if (webKitAgent == null || webKitAgent.contains(' Safari/')) return null;
  final engine = RegExp(r'\bAppleWebKit/([\d.]+)\b').firstMatch(webKitAgent);
  final version = RegExp(r'^\d+(?:\.\d+)?').stringMatch(safariVersion ?? '');
  if (engine == null || version == null) return null;
  return '$webKitAgent Version/$version Safari/${engine[1]}';
}

// Android's WebView adds `; wv` and `Version/4.0` to Chrome's user agent; some
// sites read `Version/4.0` as an outdated browser and refuse the page. Keep
// the phone's own platform and Chrome version tokens.
String? androidChromeUserAgent(String? webViewAgent) {
  if (webViewAgent == null || !webViewAgent.contains(' Chrome/')) return null;
  final updated = webViewAgent
      .replaceFirst(RegExp(r';\s*wv(?=[;)])'), '')
      .replaceFirst(RegExp(r'\s+Version/[\d.]+(?=\s+Chrome/)'), '');
  return updated == webViewAgent ? null : updated;
}

const _browserChannel = MethodChannel('app.relay/browser');

/// Browser pages that receive native events by web view (Mac and Android).
final _pages = <int, _BrowserPage>{};

/// Connects native events to a Browser page. The tab may have closed
/// while the runner was setting up the web view.
void registerBrowserView(int view, PageSurface page) {
  if (page is _BrowserPage && !page._disposed) _pages[view] = page;
}

/// Tells the Browser's pages whether a person's plain click on a link that
/// leaves the page opens it as a shown new tab, as address switching asks;
/// the native side decides what counts as such a click
/// (BrowserNewPages.swift, the Windows plugin's webview.h, LinkTabs.kt).
Future<void> setLinksOpenTabs(bool on) async {
  if (Platform.isMacOS || Platform.isAndroid) {
    await _browserChannel.invokeMethod<void>('linksOpenTabs', on);
  } else if (Platform.isWindows) {
    await setWindowsLinksOpenTabs(on);
  }
}

/// Answers native calls on the browser channel. On Mac and Android a
/// popup asks before each main-frame load (`allowPopupPage` {url, profile})
/// and a Browser page asks to open a link in another tab (`openInNewTab`
/// {view, url, show, link}). The Mac window reports leaving fullscreen
/// (`leftScreen`, no arguments). Its PDF viewer reports selected text
/// (`pdfSelection` {view, text}) and where to show the highlight menu
/// (`pdfMenu` {view, menu}). Android's WebView hands off an attachment
/// (`download` {view, url, agent, cookie, disposition, name, mime}, or
/// {view, url, unsupported} before Android 10).
Future<Object?> browserChannelCall(MethodCall call) async {
  final event = call.arguments as Map? ?? const {};
  final page = _pages[event['view']];
  switch (call.method) {
    case 'download':
      await page?._download(event);
    case 'openInNewTab':
      page?._openInNewTab(
        event['url'] as String,
        show: event['show'] == true,
        link: event['link'] == true,
      );
    case 'pdfSelection':
      if (page != null && page.pdf) {
        page._message('selection:${event['text']}');
      }
    case 'pdfMenu':
      if (page != null && page.pdf) page._showMenu(event['menu']);
    case 'allowPopupPage':
      return pageAllowed(
        event['url'] as String,
        routeOfProfile(event['profile'] as String?),
      );
    case 'leftScreen':
      await PageFullScreen.leftScreen();
    default:
      throw MissingPluginException(call.method);
  }
  return null;
}

/// Desktop only. Reads Relay's memory and each page's in one native call; a
/// page whose web process has not started yet is left out.
Future<MemoryReading> readMemory(Iterable<PageSurface> pages) =>
    readWebViewMemory({
      for (final page in pages)
        if (page is _WebPage && !page._disposed) page.controller.platform: page,
    }, _browserChannel);

/// Browser tabs keep the pages they show in the server's browsing history
/// through [history], keep the text highlighted on them and a bug report's
/// page trace through [records] (desktop only), when each is given, save
/// their downloads through [downloads], block ads through [adBlock],
/// hand the read of each page they finish loading to [onRead] and the links
/// their pages open in new tabs to [openInNewTab], and keep each tab's
/// back-forward list in [backForwardLists]. An app whose user presses
/// its Ask button calls [onAsk].
PageSurface createWebPage(
  PageSpec spec,
  void Function(bool) changed, {
  RelayApi? history,
  RelayApi? records,
  BugRecorder? appRecorder,
  BrowserDownloads? downloads,
  BrowserAdBlock? adBlock,
  PageRead? onRead,
  OpenInNewTab? openInNewTab,
  TabFiles? backForwardLists,
  VoidCallback? onAsk,
}) {
  if (spec.report != null) return _ReportPage(spec, changed, openInNewTab);
  if (spec.browser) {
    return _BrowserPage(
      spec,
      changed,
      history,
      records,
      downloads,
      adBlock,
      onRead,
      openInNewTab,
      backForwardLists,
    );
  }
  return _AppPage(spec, changed, openInNewTab, appRecorder, onAsk);
}

abstract class _WebPage extends PageSurface {
  _WebPage(this.spec, this.changed, [WebViewController? controller])
    : controller = controller ?? WebViewController();
  final PageSpec spec;
  final void Function(bool) changed;
  final WebViewController controller;
  final _ready = Completer<void>();
  bool _disposed = false;
  Json? _context;
  String? _nativeSelection;
  BuildContext? _dialogContext;

  @override
  Future<void> refreshSelection() async {
    if (!Platform.isMacOS || _disposed) return;
    final webKit = controller.platform as WebKitWebViewController;
    _nativeSelection = await _browserChannel.invokeMethod<String>(
      'selection',
      webKit.webViewIdentifier,
    );
  }

  // The Builder keeps a context for the page's JavaScript dialogs.
  @override
  Widget get widget => Builder(
    builder: (context) {
      _dialogContext = context;
      return WebViewWidget(key: ObjectKey(controller), controller: controller);
    },
  );
  @override
  void watchScroll(ValueChanged<double>? onScroll) =>
      scrollOnAndroid(controller, onScroll);
  @override
  void recordTouches(BugRecorder recorder) =>
      recordTouchesOnAndroid(controller, recorder, this);
  @override
  String get title => spec.name;
  @override
  String get url => 'about:blank';
  @override
  Json? get context => _context == null || _nativeSelection == null
      ? _context
      : {..._context!, 'selection': _nativeSelection};
  @override
  Future<void> get ready => _ready.future;

  Future<void> _initialize() async {
    try {
      await controller.setJavaScriptMode(JavaScriptMode.unrestricted);
      await controller.setOnJavaScriptAlertDialog(
        (request) => _pageDialog(request.url, request.message, cancel: false),
      );
      await controller.setOnJavaScriptConfirmDialog(
        (request) => _pageDialog(request.url, request.message),
      );
      await chooseFilesOnAndroid(controller);
      await _load();
    } catch (error) {
      _fail(error);
    }
  }

  /// Shows a page's alert or confirm; true only when OK is chosen.
  /// The title names the page's host so a website cannot pose as Relay.
  Future<bool> _pageDialog(
    String url,
    String message, {
    bool cancel = true,
  }) async {
    final context = _dialogContext;
    if (_disposed || context == null || !context.mounted) return false;
    final host = Uri.tryParse(url)?.host ?? '';
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(host.isEmpty ? 'This page says' : '$host says'),
        content: SizedBox(
          width: 420,
          child: SingleChildScrollView(child: Text(message)),
        ),
        actions: [
          if (cancel)
            TextButton(
              onPressed: () => Navigator.pop(context, false),
              child: const Text('Cancel'),
            ),
          FilledButton(
            autofocus: true,
            onPressed: () => Navigator.pop(context, true),
            child: const Text('OK'),
          ),
        ],
      ),
    );
    return ok == true;
  }

  @override
  bool get canCapture => Platform.isMacOS || Platform.isAndroid;

  @override
  Future<Uint8List> snapshot() => pageSnapshot(controller, _browserChannel);

  late final _frameCheck = FrameScreenCheck(controller);
  @override
  Future<bool> screenAllowed() async => spec.browser
      ? !await pageHasPassword(controller, requireAllFrames: true)
      : _frameCheck.allowed();

  @override
  Future<PagePicture?> preview() async =>
      _disposed ? null : pagePicture(controller, _browserChannel);

  @override
  void takeKeyboard() {
    if (Platform.isMacOS && !_disposed) takePageKeyboard(controller);
  }

  Future<void> _load();
  void _fail(Object error) {
    if (!_ready.isCompleted) _ready.completeError(error);
  }

  void _resourceError(WebResourceError error) {
    // WebKit cancels superseded loads during redirects and replacement.
    if (Platform.isMacOS && error.errorCode == -999) return;
    if (error.isForMainFrame == true) _fail(Exception(error.description));
  }

  @override
  void dispose() {
    _disposed = true;
    if (Platform.isAndroid) forgetTouchesOnAndroid(controller);
  }
}

class _BrowserPage extends _WebPage with BrowserSurface {
  _BrowserPage(
    PageSpec spec,
    void Function(bool) changed,
    this._history,
    this._records,
    this._downloads,
    this._adBlock,
    this._onRead,
    this._openInNewTabs,
    TabFiles? backForwardLists,
  ) : super(spec, changed, routedController(spec.route, spec.relayOrigin)) {
    _list = BackForwardList(controller, backForwardLists, spec.id, spec.route);
    _trace = PageTrace(controller, _records, () => title);
    PageLoadTrace(this, controller, _records ?? _history);
    _fullScreen = PageFullScreen(
      controller,
      view: () => _webViewId,
      disposed: () => _disposed,
      changed: changed,
    );
    _initialize();
  }
  BrowserRoute get _route =>
      spec.vpn && !vpnTabsOpen ? BrowserRoute.device : spec.route;
  bool get _vpn => _route == BrowserRoute.vpn;
  // A VPN tab must load nothing until routed. On Android even a script
  // (including a picture's password check) would lock in the default profile.
  bool _routed = false;
  @override
  bool get routeReady => !_vpn || _routed;
  void _requireRoute() {
    if (routeReady) return;
    if (!_ready.isCompleted) {
      throw Exception('Relay is setting up this VPN tab. Try again shortly.');
    }
    throw _vpnFailed('the tab could not be set up.');
  }

  @override
  Future<PagePicture?> preview() async => routeReady ? super.preview() : null;

  @override
  Future<bool> screenAllowed() async =>
      routeReady && await super.screenAllowed();

  Completer<void>? _navigation;
  // A document accepted at the deadline can finish after the next request
  // but before the web view announces its start.
  Completer<void>? _released;
  String? _releasedAddress;
  bool _keptPage = false;
  @override
  String? get typedUrl => _disposed || _keptPage ? null : url;
  String _title = '', _url = 'about:blank';
  final RelayApi? _history, _records;
  final BrowserDownloads? _downloads;
  final BrowserAdBlock? _adBlock;
  final PageRead? _onRead;
  final OpenInNewTab? _openInNewTabs;
  @override
  PageBlocking? blocking;
  late final PageTrace _trace;
  @override
  set shown(bool shown) => _trace.shown = shown;
  late final PageFullScreen _fullScreen;
  late final BackForwardList _list;
  // Until its first document, a web view without a start page is white,
  // which would flash in dark mode.
  late bool _empty = !spec.startPage;
  @override
  bool get empty => _empty;
  // The address this tab last counted as a visit. While a load is under way
  // its address may still pass through redirects; only the finished page counts.
  String? _visited;
  // The counted address still waiting for its one title; later title changes,
  // such as unread counts, are not sent.
  String? _untitled;
  // A restored tab's first page is not a new visit; counting it on every
  // launch would keep tabs left open at the top of the history.
  bool _restoring = false;
  // The address rule refused a main-frame address during the current load.
  bool _refused = false;
  int _generation = 0;
  String? _comment, _presentationId;
  // What scripts post later as `reply:` {id, data} or {id, error}, since
  // WebKit does not return a script's promise: transcripts and image copies.
  int _pageRequests = 0;
  final _pageReplies = <String, Completer<Json>>{};
  // Desktop only. The Mac runner lays its PDF viewer over a page that is a
  // PDF. [_pdfOpening] ends once the viewer shows or the page keeps WebKit's
  // own PDF view. [_documents] counts the documents the tab has shown, so a
  // viewer or a highlights reply meant for an earlier one is dropped.
  @override
  bool pdf = false;
  Future<void>? _pdfOpening;
  int _documents = 0;
  // Desktop only for now: highlights need the server's records.
  @override
  bool get canHighlight => _records != null;
  // The address of the document whose highlights are loaded, as that
  // document reported it (see [_documentAddress]), and its highlights by
  // id: as the server keeps them, and as shown, with changes still on their
  // way to the server.
  String? _highlightsAddress;
  String _highlightsSite = '';
  final _kept = <String, Json>{}, _shown = <String, Json>{};
  static String? _highlightScript;
  // Changes reach the server one at a time, in the order they were made.
  // The latest change of each highlight is numbered, so an earlier one that
  // fails is not undone over it.
  Future<void> _saving = Future.value();
  final _latestChange = <String, int>{};
  int _changes = 0;
  // Where the highlight menu shows, and the highlight it is for; none for
  // selected text.
  ({Rect at, String? id})? _menu;

  /// This tab's [TabFetch].
  Future<Uint8List?> _fetch(
    Uri url, {
    required int largest,
    bool followRedirects = true,
  }) => Platform.isMacOS
      ? _browserChannel
            .invokeMethod<Uint8List>('fetch', {
              'view': _webViewId,
              'url': '$url',
              'largest': largest,
              'redirects': followRedirects,
            })
            .catchError((Object _) => null)
      : fetchDirectly(
          url,
          largest: largest,
          followRedirects: followRedirects,
          proxy: _vpn ? spec.relayOrigin : null,
        );

  late final _icon = SiteIcon(
    address: () => _url,
    run: controller.runJavaScript,
    fetch: (url) => _fetch(url, largest: 512 * 1024),
    changed: () {
      if (!_disposed) changed(false);
    },
  );

  @override
  Widget get widget => Stack(
    fit: StackFit.expand,
    children: [
      super.widget,
      if (_empty)
        Builder(
          builder: (context) =>
              ColoredBox(color: Theme.of(context).colorScheme.surface),
        ),
      if (_comment != null)
        BrowserComment(text: _comment!, onDismiss: _dismissComment),
      if (_menu case final menu?)
        HighlightMenu(
          at: menu.at,
          color: menu.id == null
              ? null
              : '${_shown[menu.id]?['color'] ?? 'yellow'}',
          // A change the server does not take shows as the server keeps it
          // (see [_keep]); the menu reports nothing to the user.
          onColor: (color) =>
              (menu.id == null ? _highlight(color) : _recolor(menu.id!, color))
                  .ignore(),
          onRemove: menu.id == null ? null : () => _remove(menu.id!).ignore(),
          onDismiss: () => _showMenu(null),
        ),
    ],
  );

  void _dismissComment() {
    if (_comment == null) return;
    _comment = null;
    changed(false);
  }

  @override
  BrowserSurface get browser => this;
  @override
  bool canGoBack = false;
  @override
  bool canGoForward = false;
  @override
  String get title => _title.isEmpty ? spec.name : _title;
  @override
  String get url => _url;
  @override
  Uint8List? get icon => _icon.image;

  @override
  Future<void> _load() async {
    await routeWebView(controller, _route, spec.relayOrigin);
    _routed = true;
    if (Platform.isMacOS) {
      final version = await _browserChannel.invokeMethod<String>(
        'safariVersion',
      );
      final agent = safariUserAgent(await controller.getUserAgent(), version);
      if (agent != null) await controller.setUserAgent(agent);
      _browserChannel.setMethodCallHandler(browserChannelCall);
      await _fullScreen.attach();
      // A new document in the tab says so: the page under the PDF viewer has
      // been replaced. A load that only starts, then fails, says nothing.
      await _browserChannel.invokeMethod<void>('documentStartScript', {
        'view': _webViewId,
        'source': "if (window === top && !window.opener) { const post = (m) => (window.webkit?.messageHandlers?.RelayBrowser ?? window.RelayBrowser)?.postMessage(m); post('document'); addEventListener('pageshow', (e) => { if (e.persisted) post('shown'); }); }",
      });
    } else if (Platform.isWindows) {
      checkWindowsPagesAfterStart(controller.platform);
      if (spec.vpnGate case final gate?) {
        stopWindowsPageLoads(
          controller.platform,
          (page) => gate.leaves('$page'),
        );
      }
      await _fullScreen.attach();
    } else if (Platform.isAndroid) {
      final agent = androidChromeUserAgent(await controller.getUserAgent());
      if (agent != null) await controller.setUserAgent(agent);
    }
    await controller.setNavigationDelegate(
      NavigationDelegate(
        onNavigationRequest: (request) async {
          // Windows asks in its request filter instead (stopWindowsPageLoads).
          if (request.isMainFrame &&
              !Platform.isWindows &&
              spec.vpnGate?.leaves(request.url) == true) {
            return NavigationDecision.prevent;
          }
          if (!request.isMainFrame || await pageAllowed(request.url, _route)) {
            return !request.isMainFrame ||
                    await blocking?.navigating(request.url) != false
                ? NavigationDecision.navigate
                : NavigationDecision.prevent;
          }
          // A local page's link to a public site opens in a tab of its own.
          // Plain localhost, by a full link or a redirect, is refused: the
          // tab reaches it only as relay.localhost, and a server that
          // redirects there would otherwise open tabs without end.
          final target = Uri.tryParse(request.url);
          if (_route == BrowserRoute.local &&
              target != null &&
              ['http', 'https'].contains(target.scheme) &&
              BrowserRoute.of(target, vpn: false, local: true) !=
                  BrowserRoute.local) {
            _openInNewTab(request.url, show: true);
            return NavigationDecision.prevent;
          }
          _refused = true;
          return NavigationDecision.prevent;
        },
        onProgress: moveLoad,
        onPageStarted: (url) {
          if (_disposed) return;
          _released = null;
          _refused = false;
          _nativeSelection = null;
          _menu = null;
          _url = url;
          startLoad();
          final wasFullScreen = _fullScreen.reset();
          if (_presentationId == null) {
            _comment = null;
            _generation++;
            changed(true);
          } else if (wasFullScreen) {
            changed(false);
          }
        },
        onPageFinished: (url) async {
          final released = _released;
          // Ignore a finish naming the previous page after a different start.
          if (released == null &&
              _releasedAddress != null &&
              _historyAddress(url) == _releasedAddress &&
              _historyAddress(_url) != _releasedAddress) {
            return;
          }
          final navigation = released ?? _navigation;
          bool stale() =>
              _disposed ||
              released != null && released != _released ||
              _ready.isCompleted &&
                  navigation?.isCompleted == true &&
                  navigation != _navigation;
          if (stale()) return;
          try {
            await controller.runJavaScript(_observePage);
            if (stale()) return;
            unawaited(_icon.watch());
            unawaited(_trace.sync());
            // The page is ready without waiting for the PDF viewer or the
            // highlights. A viewer still open belonged to the page before.
            _newDocument();
            final opening = _pdfOpening = _openPdf();
            final read = await _readDocument(stale: stale);
            if (stale()) return;
            unawaited(opening.then((_) => _showHighlights()));
            endLoad();
            _visit(_title);
            _onRead?.call(spec.id, spec.vpn, read);
            final back = await controller.canGoBack();
            final forward = await controller.canGoForward();
            if (stale()) return;
            _releasedAddress = null;
            canGoBack = back;
            canGoForward = forward;
            unawaited(_list.keep(_url));
            if (!_ready.isCompleted) _ready.complete();
            if (_navigation?.isCompleted == false) _navigation!.complete();
            changed(false);
          } catch (error) {
            if (stale()) return;
            endLoad();
            _fail(error);
          }
        },
        // An address a page changes in place only refreshes the address and
        // Back/Forward state. It is not a manual change: the user's own input
        // already reports through RelayBrowser, and sites also change their
        // address by themselves.
        onUrlChange: (change) async {
          final url = change.url;
          if (_disposed || url == null || url.isEmpty) return;
          // A page can only change its own address within its origin, so
          // another origin here is a redirect of a load still under way.
          final before = Uri.tryParse(_url), after = Uri.tryParse(url);
          final inPage =
              loadProgress.value == null &&
              before?.scheme == after?.scheme &&
              before?.authority == after?.authority;
          _url = url;
          if (inPage) {
            _visit();
            unawaited(_list.keep(url));
          }
          // The Mac names the address before the page is there, and says
          // itself when the document starts.
          if (!Platform.isMacOS) _empty = false;
          // A single-page app may have moved to another of its addresses.
          // The document itself says whether it did: this address is also
          // each redirect step of a load that has not replaced it yet.
          unawaited(_showHighlights());
          (_context?['state'] as Map?)?['url'] = url;
          canGoBack = await controller.canGoBack();
          canGoForward = await controller.canGoForward();
          if (!_disposed) changed(false);
        },
        onWebResourceError: _resourceError,
        onHttpAuthRequest: proxyLoginOnAndroid(vpn: _vpn),
      ),
    );
    await _downloads?.attach(controller, _route);
    blocking = await _adBlock?.attach(
      controller,
      () => changed(false),
      refused: _keepPage,
    );
    // The pages this page opens: see BrowserNewPages, watchWindowsNewTabs,
    // BrowserPopups.kt and LinkTabs.kt.
    if (Platform.isMacOS) {
      registerBrowserView(_webViewId, this);
      await _browserChannel.invokeMethod<int>('newPages', _webViewId);
    } else if (Platform.isWindows) {
      await watchWindowsNewTabs(controller.platform, _openInNewTab);
    } else if (Platform.isAndroid) {
      _browserChannel.setMethodCallHandler(browserChannelCall);
      registerBrowserView(await watchNewPagesOnAndroid(controller), this);
    }
    // Public pages can only invalidate context; they cannot issue app commands.
    await controller.addJavaScriptChannel(
      'RelayBrowser',
      onMessageReceived: (message) => _message(message.message),
    );
    if (!spec.startPage) return _ready.complete();
    // WebKit only knows the system appearance, not Relay's own setting.
    await controller.loadHtmlString(
      '<!doctype html><title>Browser</title><style>body{font:18px system-ui;padding:40px;color:#496452}'
      '@media(prefers-color-scheme:dark){body{background:#141917;color:#9cbdad}}</style>'
      '<body>Enter an address or search above.</body>',
    );
  }

  /// Android only. Saving repeats the GET. While WebView waited for
  /// the first response the site could have joined the VPN list, or this
  /// tab could have started switching to VPN.
  Future<void> _download(Map event) async {
    if (spec.vpnGate?.leaves(event['url'] as String) == true) return;
    unawaited(_keepPage());
    await _downloads?.saveAndroid(event, _route, spec.relayOrigin);
  }

  /// A [link] click that address switching sends to a tab is the person's
  /// own load: the ad blocker judges it as a typed address, not a popup.
  void _openInNewTab(String url, {required bool show, bool link = false}) {
    if (_disposed) return;
    if (show && !link) blocking?.openedTab();
    _openInNewTabs?.call(
      spec.id,
      url,
      vpn: spec.vpn,
      local: _route == BrowserRoute.local,
      show: show,
      openedBy: link ? null : Uri.tryParse(_url),
    );
  }

  /// A message from the page's scripts, or from the Mac's PDF viewer about
  /// the PDF it shows in the page's place.
  void _message(String message) {
    if (_disposed) return;
    if (message.startsWith('trace:')) {
      _trace.note(message.substring('trace:'.length));
      return;
    }
    if (message.startsWith('icons:')) {
      unawaited(_icon.reported(message.substring('icons:'.length)));
      return;
    }
    if (message.startsWith('reply:')) {
      final reply = jsonDecode(message.substring(6)) as Map;
      final pending = _pageReplies.remove(reply['id']);
      if (reply['error'] != null) {
        pending?.completeError(StateError('${reply['error']}'));
      } else {
        pending?.complete(Map<String, dynamic>.from(reply['data'] as Map));
      }
      return;
    }
    if (_fullScreen.hears(message)) return;
    if (message == 'document') {
      _newDocument();
      blocking?.started(_url);
      return;
    }
    // The page came back from WebKit's back/forward cache.
    if (message == 'shown') {
      blocking?.started(_url);
      return;
    }
    if (message.startsWith('menu:')) {
      try {
        final menu = message.substring('menu:'.length);
        _showMenu(menu.isEmpty ? null : jsonDecode(menu));
      } on FormatException {
        // Not from the highlight script.
      }
      return;
    }
    if (message.startsWith('title:')) {
      _title = message.substring('title:'.length);
      (_context?['state'] as Map?)?['title'] = _title;
      final untitled = _untitled;
      if (untitled != null &&
          _title.isNotEmpty &&
          _historyAddress(_url) == untitled) {
        _untitled = null;
        _history?.browserTitle(untitled, _title);
      }
      changed(false);
      return;
    }
    if (message != 'interaction') {
      if (!message.startsWith('selection:')) return;
      final selection = message.substring('selection:'.length);
      if (selection.length > 4000 || _context?['selection'] == selection) {
        return;
      }
      _context?['selection'] = selection;
    }
    _nativeSelection = null;
    final presenting = _presentationId != null;
    _comment = null;
    _presentationId = null;
    _generation++;
    _context?['generation'] = _generation;
    changed(true);
    if (presenting && _navigation?.isCompleted == false) {
      unawaited(controller.runJavaScript('window.stop()'));
      _navigation!.completeError(
        StateError('Presentation interrupted by manual input.'),
      );
    }
  }

  Future<T?> _pdf<T>(String action, [Json more = const {}]) => _browserChannel
      .invokeMethod<T>('pdf', {'view': _webViewId, 'do': action, ...more});

  // A new document shows in the tab: the viewer and the highlights belonged
  // to the one before.
  void _newDocument() {
    _empty = false;
    _documents++;
    _highlightsAddress = null;
    _kept.clear();
    _shown.clear();
    _menu = null;
    if (!Platform.isMacOS) return;
    final closing = pdf;
    pdf = false;
    _pdfOpening = null;
    unawaited(_pdf<void>('close'));
    // The PDF's buttons go with its viewer.
    if (closing) changed(false);
  }

  // WebKit shows a PDF in a page with no text, title or selection events.
  // The Mac runner fetches the PDF again and shows it in its own viewer.
  Future<void> _openPdf() async {
    if (!Platform.isMacOS) return;
    final load = _documents;
    try {
      final type = await controller.runJavaScriptReturningResult(
        'document.contentType',
      );
      if (!'$type'.contains('application/pdf')) return;
      final opened = await _pdf<Map>('open');
      if (opened == null || _disposed || load != _documents) return;
      pdf = true;
      _message('title:${opened['title']}');
    } catch (_) {
      // WebKit's own PDF view stays.
    }
  }

  // The document's address without its #fragment, as the document reports
  // it. Location's own properties and plain operators cannot be replaced by
  // a page's scripts.
  static const _documentSite =
      'location.origin + location.pathname + location.search';

  /// Where the document on screen is, asked of the document itself. The
  /// tab's address cannot say: while a load is under way it is already the
  /// next page's, through every redirect step, and a page can stop that load
  /// and stay. Highlights for an address go only to a document that is there.
  Future<({String? address, String site})> _documentAddress() async {
    final raw = await controller.runJavaScriptReturningResult(
      "location.href + '\\n' + $_documentSite",
    );
    final parts = '$raw'.split('\n');
    if (parts.length != 2) return (address: null, site: '');
    return (address: _historyAddress(parts[0]), site: parts[1]);
  }

  /// Shows the highlights kept for the page's address: in the Mac's viewer
  /// for a PDF, and through the page's highlight script for a web page.
  Future<void> _showHighlights() async {
    final records = _records;
    if (records == null) return;
    final document = _documents;
    try {
      final here = await _documentAddress();
      // Nothing to do while the document and its address are the same.
      if (_disposed ||
          document != _documents ||
          here.address == _highlightsAddress) {
        return;
      }
      final address = _highlightsAddress = here.address;
      _highlightsSite = here.site;
      _kept.clear();
      _shown.clear();
      _showMenu(null);
      if (address == null) return;
      final kept = await records.highlights(address);
      // The tab may show another document, or address, by now.
      if (_disposed ||
          document != _documents ||
          address != _highlightsAddress) {
        return;
      }
      for (final highlight in kept) {
        final id = highlight['id'] as String;
        _kept[id] = highlight;
        // A highlight made while the list was on its way stays as made.
        _shown.putIfAbsent(id, () => highlight);
      }
      await _draw();
    } catch (_) {
      // The page shows without its highlights.
    }
  }

  /// Draws the shown highlights in place of those drawn before: in the Mac's
  /// viewer for a PDF, and through the page's highlight script for a web page.
  Future<void> _draw() async {
    final shown = _shown.values;
    if (pdf) {
      await _pdf<void>('marks', {
        'highlights': [
          for (final highlight in shown)
            if (highlight['marks'] != null) highlight,
        ],
      });
      return;
    }
    _highlightScript ??= await rootBundle.loadString(
      'assets/page_highlights.js',
    );
    await controller.runJavaScript(_highlightScript!);
    await controller.runJavaScript(
      'if ($_documentSite === ${jsonEncode(_highlightsSite)}) '
      'window.__relayHighlights?.set(${jsonEncode([for (final highlight in shown)
        if (highlight['marks'] == null) highlight])})',
    );
  }

  /// Shows the highlight menu where the page's highlight script or the PDF
  /// viewer says: {rect: {left, top, right, bottom}, id?}. Anything else
  /// hides it. A page's own scripts can send this too, so the menu opens
  /// only for a highlight this page was given.
  void _showMenu(Object? data) {
    ({Rect at, String? id})? menu;
    final rect = data is Map ? data['rect'] : null,
        id = data is Map ? data['id'] : null;
    if (_records != null &&
        rect is Map &&
        (id == null || _shown.containsKey(id))) {
      final sides = [
        for (final side in ['left', 'top', 'right', 'bottom']) rect[side],
      ];
      if (sides.every((side) => side is num && side.isFinite)) {
        final [left, top, right, bottom] = [
          for (final side in sides) (side as num).toDouble(),
        ];
        menu = (at: Rect.fromLTRB(left, top, right, bottom), id: id as String?);
      }
    }
    if (menu == _menu) return;
    _menu = menu;
    changed(false);
  }

  /// Highlights the selected text in [color] and keeps it on the server.
  Future<void> _highlight(String color) async {
    _showMenu(null);
    // The document on screen must be the one whose highlights are loaded.
    await _showHighlights();
    final here = await _documentAddress();
    if (here.address == null || here.address != _highlightsAddress) return;
    final place = _place;
    final id = const Uuid().v4();
    final viewer = pdf;
    Object? added;
    if (viewer) {
      added = (await _pdf<Map>('highlight', {
        'id': id,
        'color': color,
      }))?['added'];
    } else {
      // The page's selection is gone with the highlight; the page observer
      // keeps the last one while the page is out of focus.
      final data = await pageJson(
        controller,
        '(() => { const change = $_documentSite === ${jsonEncode(_highlightsSite)}'
        ' ? window.__relayHighlights?.add(${jsonEncode(id)}, ${jsonEncode(color)}) ?? null : null;'
        " if (change) window.__relaySelection = ''; return JSON.stringify(change); })()",
      );
      added = data is Map ? data['added'] : null;
      if (added != null) _message('selection:');
    }
    final records = _records;
    if (!_still(place) || records == null) return;
    if (added is! Map || added['text'] is! String) return;
    // A web page's own scripts can answer in the highlight script's place, so
    // only its quoted text is taken from the answer: the address, id and
    // colour are Relay's.
    final Json highlight = {
      'id': id,
      'text': added['text'],
      'color': color,
      if (viewer)
        'marks': added['marks']
      else ...{
        'prefix': '${added['prefix'] ?? ''}',
        'suffix': '${added['suffix'] ?? ''}',
      },
    };
    _shown[id] = highlight;
    await _keep(
      place,
      id,
      _number(id),
      highlight,
      () => records.saveHighlight(place.address!, highlight),
    );
  }

  Future<void> _recolor(String id, String color) async {
    _showMenu(null);
    final shown = _shown[id], place = _place;
    if (shown == null) return;
    final recolored = _shown[id] = {...shown, 'color': color};
    final change = _number(id);
    await _changeShown('recolor', {'id': id, 'color': color});
    await _keep(
      place,
      id,
      change,
      recolored,
      () => _records!.recolorHighlight(id, color),
    );
  }

  Future<void> _remove(String id) async {
    _showMenu(null);
    final place = _place;
    if (_shown.remove(id) == null) return;
    final change = _number(id);
    await _changeShown('remove', {'id': id});
    await _keep(place, id, change, null, () => _records!.forgetHighlight(id));
  }

  // Changes a highlight in the PDF viewer or on the page.
  Future<void> _changeShown(String action, Json change) async {
    if (pdf) return _pdf<void>(action, change);
    await controller.runJavaScript(
      'if ($_documentSite === ${jsonEncode(_highlightsSite)}) '
      'window.__relayHighlights?.$action(${jsonEncode(change['id'])}, ${jsonEncode(change['color'])})',
    );
  }

  // The document and address whose highlights are loaded.
  ({int document, String? address}) get _place =>
      (document: _documents, address: _highlightsAddress);

  bool _still(({int document, String? address}) place) =>
      !_disposed && place == _place;

  // Numbers a change of the highlight [id] when it is made, before the
  // screen shows it, so a quicker failure of an earlier one sees it.
  int _number(String id) => _latestChange[id] = ++_changes;

  /// Sends the [change] of the highlight [id] to the server after those
  /// before it; [now] is the highlight as the change leaves it, none once
  /// removed.
  /// What the server takes is kept. When it takes nothing and no later
  /// change of the highlight waits, the highlight shows again as the server
  /// keeps it. Neither touches a document or address the tab has left.
  Future<void> _keep(
    ({int document, String? address}) place,
    String id,
    int change,
    Json? now,
    Future<void> Function() send,
  ) {
    return _saving = _saving.then((_) async {
      try {
        await send();
        if (!_still(place)) return;
        if (now == null) {
          _kept.remove(id);
        } else {
          _kept[id] = now;
        }
      } catch (_) {
        if (!_still(place) || _latestChange[id] != change) return;
        final kept = _kept[id];
        if (kept == null) {
          _shown.remove(id);
        } else {
          _shown[id] = kept;
        }
        try {
          await _draw();
        } catch (_) {
          // The tab is closing or has moved on.
        }
      }
    });
  }

  // A VPN tab never falls back to the device's own network; a load that
  // fails or gets no answer says so.
  static Exception _vpnFailed(String detail) => Exception(
    'The page did not load through the VPN: $detail '
    'If no page loads, check NordVPN in WSL.',
  );

  @override
  void _resourceError(WebResourceError error) {
    // WebKit ends a load with "Frame load interrupted" (102) when the load
    // became a download, and also when the address rule refused a redirect,
    // which still fails. After a download the page shown before stays.
    if (Platform.isMacOS &&
        error.errorCode == 102 &&
        error.isForMainFrame == true &&
        !_refused) {
      unawaited(_keepPage());
      return;
    }
    if (_vpn && error.isForMainFrame == true && error.errorCode != -999) {
      _fail(_vpnFailed(error.description));
    } else {
      super._resourceError(error);
    }
  }

  @override
  void _fail(Object error) {
    super._fail(error);
    endLoad(failed: true);
    if (_navigation?.isCompleted == false) _navigation!.completeError(error);
  }

  // The page's own address comes back before a pending navigate returns,
  // so a typed address never records the downloaded file's address.
  Future<void> _keepPage() async {
    final navigation = _navigation;
    _keptPage = true;
    final url = await controller.currentUrl();
    if (_disposed || navigation != _navigation) return;
    _url = url ?? 'about:blank';
    spec.vpnGate?.loading(_url);
    endLoad();
    if (navigation != null && !navigation.isCompleted) navigation.complete();
    changed(false);
  }

  // A reload or #fragment change of the page shown is not another visit.
  void _visit([String? title]) {
    final address = _historyAddress(_url);
    if (_history == null || address == null || address == _visited) return;
    final restored = _restoring;
    _visited = address;
    _restoring = false;
    _untitled = (restored || (title?.isNotEmpty ?? false)) ? null : address;
    if (!restored) _history.browserVisit(address, title);
  }

  int get _webViewId =>
      (controller.platform as WebKitWebViewController).webViewIdentifier;

  @override
  bool get fullScreen => _fullScreen.on;

  @override
  Future<void> fillScreen(bool on) => _fullScreen.fill(on);

  @override
  void dispose() {
    super.dispose();
    _trace.dispose();
    blocking?.dispose();
    endLoad(closed: true);
    // A load the user has moved past, such as a tab switched to the other
    // network, ends quietly.
    if (_navigation?.isCompleted == false) _navigation!.complete();
    _list.close();
    // The closed web view stops its page, with its scripts and connections,
    // instead of running on until it is freed; its callbacks return early.
    unawaited(
      controller.loadRequest(Uri.parse('about:blank')).catchError((_) {}),
    );
    _pages.removeWhere((_, page) => page == this);
    // Closing the tab closes its popup windows and ends its PDF's fetch.
    if (Platform.isMacOS) {
      _pdf<void>('close').catchError((_) {});
      _browserChannel
          .invokeMethod<int>('closePopups', _webViewId)
          .catchError((_) => 0);
    }
  }

  @override
  Future<Json> read() async {
    _requireRoute();
    // A PDF still being fetched is worth a short wait for its text: the
    // server allows a read 8 seconds.
    await _pdfOpening?.timeout(const Duration(seconds: 5), onTimeout: () {});
    final result = await _readDocument();
    final shown = pdf ? await _pdf<Map>('text') : null;
    if (shown != null) {
      // From the page in view onward, so `pdf` says where the text starts.
      result['text'] = shown['text'];
      result['pdf'] = {'page': shown['page'], 'pages': shown['pages']};
    }
    return result;
  }

  Future<Json> _readDocument({bool Function()? stale}) async {
    final data = await pageJson(
      controller,
      _readPage(
        await passwordCheck(),
        Platform.isMacOS || Platform.isWindows
            ? await pageImagesScript()
            : null,
      ),
    ).timeout(const Duration(seconds: 20));
    final result = Map<String, dynamic>.from(data as Map);
    await refreshSelection();
    if (stale?.call() == true) return result;
    if (_nativeSelection != null) result['selection'] = _nativeSelection;
    // WebKit's page for a PDF has no title; the viewer gave the PDF's own.
    if (pdf) result['title'] = _title;
    _url = result['url'] as String;
    _title = result['title'] as String;
    _context = {
      'viewId': 'browser',
      'generation': _generation,
      'state': {
        'sessionId': spec.sessionId,
        'tabId': spec.id,
        'url': _url,
        'title': _title,
      },
      'selection': result['selection'],
    };
    return result;
  }

  /// Runs the script [script] makes from a new reply id, and waits up to
  /// [within] for the `reply:` it posts; [late] says what did not answer.
  Future<Json> _askPage(
    String Function(String id) script,
    Duration within,
    String late,
  ) async {
    _requireRoute();
    final id = '${++_pageRequests}';
    final reply = _pageReplies[id] = Completer<Json>();
    try {
      await controller.runJavaScript(script(id));
      return await reply.future.timeout(
        within,
        onTimeout: () => throw StateError(late),
      );
    } finally {
      _pageReplies.remove(id);
    }
  }

  // Desktop only. Each call asks YouTube again for the video the tab shows.
  @override
  Future<Json> loadTranscript() async => transcriptFromSegments(
    await _askPage(
      (id) =>
          youtubeTranscriptScript.replaceFirst('REQUEST_ID', jsonEncode(id)),
      const Duration(seconds: 7),
      'YouTube did not answer in time.',
    ),
  );

  // Desktop only; see page_image_copy.dart.
  @override
  Future<Json> copyImage(String id) async {
    if (!Platform.isMacOS && !Platform.isWindows) {
      throw StateError('Only the desktop app copies images.');
    }
    return copyPageImage(
      id,
      ask: _askPage,
      fetch: _fetch,
      route: _route,
      hasPassword: () => pageHasPassword(controller),
    );
  }

  @override
  Future<void> showAgent(PageCue? cue) async {
    if (routeReady) await drawPageCue(controller, cue, this);
  }

  static String? _formsScript;

  // Desktop only; see assets/page_forms.js.
  @override
  Future<Json> readForm() => _forms('read');

  @override
  Future<Json> fillForm(String token, List<Object?> fields) =>
      fillReadForm(_forms, token, fields);

  Future<Json> _forms(String action, [Json? request]) async {
    if (!Platform.isMacOS && !Platform.isWindows) {
      throw StateError('Only the desktop app fills forms.');
    }
    if (pdf) {
      throw StateError('This tab shows a PDF, which has no form fields.');
    }
    _formsScript ??= await rootBundle.loadString('assets/page_forms.js');
    final data = await pageJson(
      controller,
      'JSON.stringify(($_formsScript)'
      '(${jsonEncode(action)}, ${jsonEncode(request)}))',
    ).timeout(const Duration(seconds: 6));
    return Map<String, dynamic>.from(data as Map);
  }

  // Desktop only. The transcript pane polls this while it is open.
  @override
  Future<double?> playbackTime() async {
    if (_disposed || !routeReady) return null;
    final result = await controller.runJavaScriptReturningResult(
      youtubePlaybackTimeScript,
    );
    final seconds = double.tryParse('$result');
    return seconds == null || seconds < 0 ? null : seconds;
  }

  @override
  Future<bool> playing() async {
    if (_disposed || !routeReady) return false;
    final playing = Platform.isMacOS
        ? await _browserChannel.invokeMethod<bool>('playing', _webViewId)
        : Platform.isWindows
        ? await windowsPlayingAudio(controller.platform)
        : null;
    if (playing != null) return playing;
    final count = await controller.runJavaScriptReturningResult(
      "[...document.querySelectorAll('video,audio')]"
      '.filter(m => !m.paused && !m.muted && m.volume > 0).length',
    );
    return (double.tryParse('$count') ?? 0) > 0;
  }

  @override
  Future<void> navigate(String text, {bool restoring = false}) async {
    _requireRoute();
    final target = await browserUrl(text, _route);
    spec.vpnGate?.loading('$target');
    _restoring = restoring;
    _keptPage = false;
    // During another load the tab's address may already be ahead of its document.
    final canCheck =
        _presentationId == null && loadProgress.value == null && !loadFailed;
    final before = _historyAddress(_url);
    final navigation = _navigation = Completer<void>();
    final reopened = restoring && await _list.reopen(text);
    if (_disposed) return;
    if (!reopened) await controller.loadRequest(target);
    try {
      await navigation.future.timeout(const Duration(seconds: 30));
    } on TimeoutException {
      // End only the wait. The real finish still reads and records the page.
      final arrived = canCheck && await _documentArrived(before);
      if (navigation.isCompleted) return navigation.future;
      if (arrived && navigation == _navigation) {
        _empty = false;
        _released = navigation;
        _releasedAddress = _historyAddress(_url);
        navigation.complete();
        return;
      }
      if (_vpn) throw _vpnFailed('no answer in 30 s.');
      rethrow;
    }
  }

  Future<bool> _documentArrived(String? before) async {
    final address = _historyAddress(_url);
    if (address == null || address == before) return false;
    try {
      final page = await pageJson(
        controller,
        '$_observePage;JSON.stringify({address:location.href,state:document.readyState})',
      ).timeout(const Duration(seconds: 1)) as Map;
      return address == _historyAddress(_url) &&
          (page['state'] == 'interactive' || page['state'] == 'complete') &&
          _historyAddress(page['address']) == address;
    } catch (_) {
      return false;
    }
  }

  @override
  Future<void> goBack() async {
    _requireRoute();
    if (await controller.canGoBack()) await controller.goBack();
  }

  @override
  Future<void> browserAction(String action) async {
    _requireRoute();
    if (action == 'forward' && await controller.canGoForward()) {
      await controller.goForward();
    }
    if (action == 'reload') await controller.reload();
    if (action == 'highlight') await _highlight('yellow');
    if (pdf && pdfActions.contains(action)) await _pdf<void>(action);
  }

  @override
  Future<Json> presentOnCurrentView(Json command) => _context == null
      ? present({...command, 'expectedGeneration': _generation})
      : super.presentOnCurrentView(command);

  @override
  Future<Json> present(Json command) async {
    await ready.timeout(const Duration(seconds: 20));
    final intent = Map<String, dynamic>.from(command['intent'] as Map);
    if (command['expectedGeneration'] != _generation) {
      return {'status': 'stale'};
    }
    final id = command['id'] as String;
    _presentationId = id;
    _dismissComment();
    try {
      if (intent['viewId'] != 'browser' ||
          (intent['targetIds'] as List?)?.isNotEmpty == true) {
        throw StateError('Unsupported browser presentation.');
      }
      final target = (intent['state'] as Map?)?['url'];
      if (target is String) await navigate(target);
      await read();
      if (_disposed || _presentationId != id) return {'status': 'stale'};
      final explanation = intent['explanation'] as String?;
      if (explanation != null) {
        _comment = explanation;
        changed(false);
        await WidgetsBinding.instance.endOfFrame.timeout(
          const Duration(seconds: 20),
        );
        if (_disposed || _presentationId != id) return {'status': 'stale'};
      }
      _generation++;
      _context!['generation'] = _generation;
      return {'status': 'applied', 'context': _context};
    } catch (_) {
      if (_presentationId == id && !_disposed) _dismissComment();
      rethrow;
    } finally {
      if (_presentationId == id) _presentationId = null;
    }
  }

  @override
  void cancel(String commandId) {
    if (_disposed || _presentationId != commandId) return;
    _presentationId = null;
    _dismissComment();
    unawaited(controller.runJavaScript('window.stop()'));
    if (_navigation?.isCompleted == false) {
      _navigation!.completeError(StateError('Presentation cancelled.'));
    }
  }
}

abstract class _HostedPage extends _WebPage {
  _HostedPage(super.spec, super.changed, this._openInNewTabs, [this.recorder]);
  final BugRecorder? recorder;
  final OpenInNewTab? _openInNewTabs;
  Completer<Json>? _presentation;
  String? _presentationId;

  @override
  Future<void> _load() async {
    await controller.setNavigationDelegate(
      NavigationDelegate(
        onNavigationRequest: (request) {
          if (!request.isMainFrame) return NavigationDecision.navigate;
          final target = Uri.tryParse(request.url);
          if (target != null && ['http', 'https'].contains(target.scheme)) {
            // Only the host page loads here; any other link, a shared file on
            // Relay's own address too, opens in a tab beside this one.
            if (target.origin == spec.relayOrigin.origin &&
                target.path == spec.hostUri.path) {
              return NavigationDecision.navigate;
            }
            unawaited(openLink(target, spec.id, _openInNewTabs));
          }
          return NavigationDecision.prevent;
        },
        onWebResourceError: _resourceError,
        onHttpAuthRequest: proxyLoginOnAndroid(vpn: false),
      ),
    );
    if (Platform.isAndroid) await ignoreDownloadsOnAndroid(controller);
    await controller.addJavaScriptChannel(
      'RelayHost',
      onMessageReceived: (message) {
        if (_disposed) return;
        final data = jsonDecode(message.message) as Json;
        if (data['token'] != spec.id || !_acceptsVersion(data)) return;
        if (data['type'] == 'relay.screenChecked') {
          return _frameCheck.answer(data);
        }
        if (data['type'] == 'relay.activity') {
          recorder?.appActivity(
            spec.appId,
            spec.name,
            data,
            message.message.length,
          );
          return;
        }
        if (data['type'] == 'relay.ask') return _asked();
        if (data['type'] == 'relay.canGoBack') {
          canGoBack = data['canGoBack'] == true;
          return changed(false);
        }
        final result = [
          'relay.presented',
          'relay.navigation',
        ].contains(data['type']);
        if (result && data['commandId'] != _presentationId) return;
        _nativeSelection = null;
        if (data['context'] is Map) {
          _context = Map<String, dynamic>.from(data['context'] as Map);
        }
        final manual = _updateContext(data);
        if (data['type'] == 'relay.ready') {
          canGoBack = false;
          if (!_ready.isCompleted) _ready.complete();
          _readied();
        }
        if (result && _presentation?.isCompleted == false) {
          _presentation!.complete(data);
        }
        changed(manual);
      },
    );
    await controller.loadRequest(spec.hostUri);
  }

  /// The app's last answer; its newly loaded page starts at no.
  @override
  bool canGoBack = false;
  @override
  Future<void> goBack() => controller.runJavaScript(
    'window.relayPresent(${jsonEncode({'type': 'relay.goBack'})})',
  );

  bool _acceptsVersion(Json data);
  bool _updateContext(Json data);
  void _readied() {}
  void _asked() {}
  Json _bridgeCommand(Json command);

  @override
  Future<Json> present(Json command) async {
    await ready.timeout(const Duration(seconds: 20));
    final payload = _bridgeCommand(command);
    _presentation = Completer<Json>();
    _presentationId = command['id'] as String;
    await controller.runJavaScript(
      'window.relayPresent(${jsonEncode(payload)})',
    );
    return _presentation!.future.timeout(const Duration(seconds: 30));
  }

  @override
  void _fail(Object error) {
    super._fail(error);
    if (_presentation?.isCompleted == false) {
      _presentation!.completeError(error);
    }
  }

  @override
  void cancel(String commandId) {
    if (_disposed) return;
    unawaited(
      controller.runJavaScript(
        'window.relayPresent(${jsonEncode({'type': 'relay.cancel', 'commandId': commandId})})',
      ),
    );
  }
}

class _AppPage extends _HostedPage {
  _AppPage(
    super.spec,
    super.changed,
    super._openInNewTabs,
    super.recorder,
    this._onAsk,
  ) {
    recorder?.addListener(_sendRecording);
    _initialize();
  }

  @override
  Future<void> sendReport(Json data) => controller.runJavaScript(
    'window.relayPresent(${jsonEncode({...data, "type": "relay.report"})})',
  );

  void _sendRecording() {
    if (!_disposed && _ready.isCompleted && recorder != null) {
      final data = {'type': 'relay.recording', 'recording': recorder!.noting};
      // A frame may have gone away. Its next ready resends the current state.
      unawaited(
        controller
            .runJavaScript('window.relayPresent(${jsonEncode(data)})')
            .catchError((Object _) {}),
      );
    }
  }

  @override
  void dispose() {
    recorder?.removeListener(_sendRecording);
    super.dispose();
  }

  final VoidCallback? _onAsk;
  @override
  void _asked() => _onAsk?.call();

  String? _theme, _sentTheme;

  @override
  Widget get widget => Builder(
    builder: (context) {
      _theme = jsonEncode({
        'type': 'relay.theme',
        'theme': appTheme(Theme.of(context)),
      });
      _sendTheme();
      return super.widget;
    },
  );

  // A reloaded app starts with its own defaults, so each ready gets the theme.
  @override
  void _readied() {
    _sentTheme = null;
    _sendTheme();
    _sendRecording();
  }

  void _sendTheme() {
    if (_disposed || !_ready.isCompleted || _theme == _sentTheme) return;
    _sentTheme = _theme;
    unawaited(controller.runJavaScript('window.relayPresent($_theme)'));
  }

  @override
  bool _acceptsVersion(Json data) => data['version'] == 2;
  @override
  bool _updateContext(Json data) => data['type'] == 'relay.context';
  @override
  Json _bridgeCommand(Json command) => {
    'type': 'relay.present',
    'commandId': command['id'],
    'intent': command['intent'],
    'expectedGeneration': command['expectedGeneration'],
  };
}

class _ReportPage extends _HostedPage {
  _ReportPage(super.spec, super.changed, super._openInNewTabs) {
    _context = {'legacy': true, 'source': spec.report!['source']};
    _initialize();
  }
  bool _receivedContext = false;
  @override
  bool _acceptsVersion(Json data) => true;
  @override
  bool _updateContext(Json data) {
    if ([
      'relay.ready',
      'relay.context',
      'relay.navigation',
    ].contains(data['type'])) {
      _context = {
        'legacy': true,
        'source': data.containsKey('source')
            ? data['source']
            : _context?['source'],
        'sectionId': data['sectionId'],
        'selection': data['selection'],
        'viewState': data['viewState'],
      };
    }
    if (data['type'] != 'relay.context') return false;
    final source = data['source'];
    final expected = spec.report?['source'];
    final initial =
        spec.appView?['native'] == true &&
        !_receivedContext &&
        source is Map &&
        expected is Map &&
        [
          'appId',
          'resourceId',
          'revision',
        ].every((key) => source[key] == expected[key]);
    _receivedContext = true;
    return !initial;
  }

  @override
  MessageContext? messageContext(
    String appId,
    String? token, {
    String? selection,
  }) {
    final context = {...this.context!, 'selection': ?selection};
    final source = context['source'] as Json?;
    return (
      fields: {
        'appContext': {
          'appId': appId,
          'viewToken': token,
          if (context['viewState'] != null) 'viewState': context['viewState'],
        },
        if (source != null)
          'context': {...context, 'viewToken': token}..remove('legacy'),
      },
      savedSource: source,
      anchorsView: source != null,
    );
  }

  @override
  Json _bridgeCommand(Json command) => {
    'type': 'relay.navigate',
    'commandId': command['id'],
    'source': command['source'],
    'sectionId': command['sectionId'],
    'highlightIds': command['highlightIds'] ?? [],
    'viewState': command['viewState'],
  };
}

/// The address history keeps for [url], without its #fragment, or null for
/// pages it skips: anything but an HTTP or HTTPS website.
String? _historyAddress(String url) {
  final uri = Uri.tryParse(url);
  if (uri == null || !['http', 'https'].contains(uri.scheme)) return null;
  if (uri.host.isEmpty) return null;
  return uri.removeFragment().toString();
}
