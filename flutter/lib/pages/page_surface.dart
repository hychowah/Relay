import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';

import 'browser_route.dart';
import '../relay_api.dart';
import 'vpn_sites.dart';

/// Whether this device opens VPN tabs ([BrowserRoute.vpn]): the Mac, Windows
/// and Android apps; elsewhere a VPN tab loads as a normal one.
bool get vpnTabsOpen =>
    defaultTargetPlatform == TargetPlatform.macOS ||
    defaultTargetPlatform == TargetPlatform.windows ||
    defaultTargetPlatform == TargetPlatform.android;

/// Removes WebRTC from a VPN tab's page on Windows and Android, run in every
/// frame before the page's own scripts. WebRTC's UDP ignores the proxy and
/// would show the device's own address, and neither WebView2 nor Android's
/// WebView offers a setting that keeps it to the proxy (WebView2 ignores
/// Chromium's --force-webrtc-ip-handling-policy).
const noWebRtcScript =
    "for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection']) "
    'delete window[name];';

class PageSpec {
  PageSpec({
    required this.id,
    required this.appId,
    required this.name,
    required this.sessionId,
    required this.relayOrigin,
    this.appView,
    this.report,
    this.route = BrowserRoute.device,
    this.vpnGate,
    this.startPage = true,
  });
  final String id, appId, name, sessionId;
  final Uri relayOrigin;
  final Json? appView;
  final Json? report;

  /// How a Browser tab's pages reach websites.
  final BrowserRoute route;
  bool get vpn => route == BrowserRoute.vpn;

  /// Set for a normal Browser tab only: what its page asks before each
  /// main-frame load it starts itself.
  final VpnSiteGate? vpnGate;

  /// Whether a Browser page first loads Relay's start page. False when the
  /// caller loads an address next, so Back never reaches a start page the
  /// user did not see.
  final bool startPage;
  bool get browser => appId == WorkspaceApp.browserId;
  Uri get hostUri => relayOrigin
      .resolve('/flutter-host.html')
      .replace(
        queryParameters: {'view': id},
        // Encode the nested URL's percent escapes too; the host decodes this once.
        fragment: Uri.encodeComponent(
          jsonEncode({...appView!, 'protocolVersion': report == null ? 2 : 1}),
        ),
      );
}

/// What a read of tab [tabId]'s Browser page found ([BrowserSurface.read]),
/// with `password: true` when the page shows a password field; [vpn] says
/// whether the tab is a VPN tab.
typedef PageRead = void Function(String tabId, bool vpn, Json read);

/// Opens [url], which the page of tab [openerId] asked to open
/// in a new tab, as a new Browser tab on the opener's network ([vpn]), or on
/// VPN for a listed VPN site (`VpnSites`); [show]
/// selects it, else it loads behind the shown tab. [local] says the user
/// opened it from chat, an app's tab or a local page, so a local address
/// gets a local tab (`BrowserRoute.of`). The new tab applies its route's
/// address rule as it loads, as for a typed address. [openedBy] is the
/// address of the Browser page that opened it, if a page did; the ad
/// blocker judges the new tab's first seconds by it.
typedef OpenInNewTab = void Function(
  String openerId,
  String url, {
  required bool vpn,
  required bool local,
  required bool show,
  Uri? openedBy,
});

typedef MessageContext = ({Json fields, Json? savedSource, bool anchorsView});

/// A page picture: a JPEG of the visible page, 1000 pixels wide (on Android
/// its longer side), or the page's own size if smaller, and whether the page
/// had a password field when it was taken (assets/page_password.js).
typedef PagePicture = ({Uint8List jpeg, bool password});

/// A page's web process and its footprint in bytes: Activity Monitor's Memory on
/// macOS, or Task Manager's private working set on Windows. Pages can share a
/// process.
typedef PageMemory = ({int process, int bytes});

/// Relay's own footprint and each page's, read together.
typedef MemoryReading = ({int app, Map<PageSurface, PageMemory> pages});

/// The workspace owns tab/context policy; this boundary owns native page lifetime.
abstract class PageSurface {
  Widget get widget;
  String get title;
  String get url;

  /// The address reached by a typed navigation, or null when the previous
  /// page stayed in place, for example after a download.
  String? get typedUrl => url;
  Json? get context;
  Future<void> get ready;
  BrowserSurface? get browser => null;
  Future<void> refreshSelection() async {}

  /// A fresh check of the page for password fields. Only agent captures
  /// require this check. A page that cannot answer stays private.
  Future<bool> screenAllowed() async => false;
  bool get canCapture => false;
  Future<Uint8List> snapshot() =>
      throw UnsupportedError('Page capture is unavailable.');

  /// A picture of the page as it is now; null where there is none (a PDF in
  /// Relay's viewer on the Mac).
  Future<PagePicture?> preview() async => null;

  /// Desktop only (macOS). Gives the page the keyboard, as a click on it does.
  void takeKeyboard() {}

  /// Android only. Calls [onScroll] with the page's own vertical scroll
  /// offset, in logical pixels, each time it changes; null stops. Scrolling
  /// inside one of the page's scrolling elements is not reported, as an
  /// app tab's frame scrolls.
  void watchScroll(ValueChanged<double>? onScroll) {}

  /// Android only. For the page's whole life, notes in [recorder] each touch sequence the page's web view receives
  /// (`recordTouchesOnAndroid`).
  void recordTouches(BugRecorder recorder) {}

  /// Sends private evidence only through a dedicated report form's origin-bound host.
  Future<void> sendReport(Json data) =>
      throw UnsupportedError('No report form.');
  Future<Json> present(Json command);

  /// Shows a view from where the page is now. The page takes one at a time, as
  /// an app refuses two at once and the answer to one says where the next
  /// starts. [wanted] is asked when its turn has come: after a no the page
  /// hears nothing, and the answer is stale.
  Future<Json> presentOnCurrentView(Json command, {bool Function()? wanted}) =>
      _lastView = _presentAfter(_lastView, command, wanted);

  Future<Json>? _lastView;
  Future<Json> _presentAfter(
    Future<Json>? last,
    Json command,
    bool Function()? wanted,
  ) async {
    if (last != null) {
      try {
        await last;
      } catch (_) {
        // Whoever asked for that view hears of it.
      }
    }
    if (wanted?.call() == false) return {'status': 'stale'};
    return present({...command, 'expectedGeneration': viewGeneration});
  }

  /// The generation of the view the page shows now.
  @protected
  Object get viewGeneration => context?['generation'] ?? 0;

  /// A [selection] chosen outside the page replaces the page's own.
  MessageContext? messageContext(
    String appId,
    String? token, {
    String? selection,
  }) {
    final surface = context;
    if (surface == null) return null;
    return (
      fields: {
        'appContext': {
          'appId': appId,
          'viewToken': token,
          'surface': {...surface, 'selection': ?selection},
        },
      },
      savedSource: null,
      anchorsView: true,
    );
  }

  /// Whether [goBack] goes one step back inside this page.
  bool get canGoBack => false;
  Future<void> goBack() async {}

  void cancel(String commandId);
  void dispose();
}

/// What the agent does, as a page shows it; assets/page_cue.js draws one icon
/// for each, by its name.
enum AgentActivity {
  read,
  transcript,
  form,
  fill,
  copyImage,
  open,
  search,
  work,
  think,
}

/// What a Browser page shows of the agent: what it does [now], and the [step]
/// it just finished on this page, given once so its movement plays once.
/// [targets] are ids from the page's own form read or image list. The page's
/// scripts can see a cue, so it holds no text from the chat or the page.
typedef PageCue = ({
  AgentActivity now,
  ({AgentActivity action, List<String> targets})? step,
});

/// How long a cue stays without being shown again.
const cueLasts = Duration(seconds: 3);

const pdfActions = ['downloadPdf', 'zoomOut', 'zoomIn', 'zoomFit'];

/// Runs assets/page_forms.js in a page with an action and its request.
typedef PageForms = Future<Json> Function(String action, [Json? request]);

/// Fills [fields] through [forms] only once the page shows it still holds the
/// read's [token]: a page reached since then, as by Back, never gets the
/// values. The fill script checks again, but by then the values are in the
/// page's script.
Future<Json> fillReadForm(
  PageForms forms,
  String token,
  List<Object?> fields,
) async {
  if ((await forms('token'))['token'] != token) {
    throw StateError(
      'The page changed since browser.form; read the form again.',
    );
  }
  final result = await forms('fill', {'token': token, 'fields': fields});
  if (result['error'] case final String error) throw StateError(error);
  return result;
}

mixin BrowserSurface {
  /// Desktop only. Whether the page's tab is shown, set by [ShownPageTraces]:
  /// only a shown page notes the mouse and scrolling in the background.
  set shown(bool shown) {}

  /// Whether the tab's network route allows page scripts to run yet.
  bool get routeReady => true;

  Future<Json> read();

  /// Whether the page plays sound now, which keeps a hidden tab loaded. On
  /// the Mac and Windows the web view answers for the whole page; on Android
  /// only the audio and video elements in the page's own document are seen.
  Future<bool> playing() async => false;

  Future<Json> loadTranscript();

  /// The video's play time in seconds, or null when no video content plays.
  Future<double?> playbackTime();

  /// Desktop only. The form fields a person can see on the page, each with
  /// Relay's id, and the token of this read (assets/page_forms.js).
  Future<Json> readForm() async =>
      throw StateError('This Browser cannot fill forms.');

  /// Desktop only. Fills [fields], each `{id, value}`, from the read whose
  /// [token] the page still holds, and outlines them for the user to check.
  /// Relay itself does not submit; the page's own scripts can.
  Future<Json> fillForm(String token, List<Object?> fields) async =>
      throw StateError('This Browser cannot fill forms.');

  /// Desktop only. Copies the page's image [id], from [read]'s list, for the
  /// chat and the model (page_image_copy.dart): `{name, width, height,
  /// file, png}`, the two images in base64.
  Future<Json> copyImage(String id) async =>
      throw StateError('Only the desktop app copies images.');

  int _captures = 0;
  bool get capturing => _captures > 0;

  /// Clear the pointer immediately and keep renewals out of a model image,
  /// even if two screen requests overlap. The next renewal brings it back.
  Future<Uint8List> withoutAgent(Future<Uint8List> Function() snapshot) async {
    _captures++;
    try {
      await showAgent(null);
      return await snapshot();
    } finally {
      _captures--;
    }
  }

  /// Shows the agent at work on this page, for [cueLasts] unless shown again;
  /// null takes it away. Decoration only: it never throws, and takes no mouse
  /// or keyboard.
  Future<void> showAgent(PageCue? cue) async {}

  /// The site's own icon as a small PNG, for the tab's listings; null while
  /// none has loaded for the site shown.
  Uint8List? get icon => null;

  /// How far the page's current load has come, 0 to 1; null while no load
  /// is under way. Every load ends at null: finished, failed, kept on the old
  /// page, or with the page closed. The page moves it, and passes it to
  /// [startLoad] and [endLoad]; the phone and [PageLoadTrace] listen.
  final loadProgress = ValueNotifier<double?>(null);

  /// Whether the page's last load ended without its page, such as offline;
  /// set as [loadProgress] returns to null, cleared as the next load starts.
  bool get loadFailed => _loadFailed;
  bool _loadFailed = false;

  /// Whether a new page has shown no document yet. A failed load leaves it so
  /// on the Mac. Windows shows an error page instead, and also reports a site's
  /// own page as failed when it answers with an error such as 403. Android is
  /// unchecked.
  bool get empty => false;

  /// Whether the page was closed during its last load.
  bool get loadClosed => _loadClosed;
  bool _loadClosed = false;

  /// Starts a load at 0, with no failure yet.
  void startLoad() {
    _loadFailed = false;
    loadProgress.value = 0;
  }

  /// Moves the load under way to [percent]; reports for no load change
  /// nothing.
  void moveLoad(int percent) {
    if (loadProgress.value != null) loadProgress.value = percent / 100;
  }

  /// Ends the load under way, if one is; [failed] when it ended without its
  /// page, [closed] when the page closed first. A later end of the same load,
  /// such as the finish that follows a failure, changes nothing; a page that
  /// loaded but whose reading then failed ends its load first, as loaded.
  void endLoad({bool failed = false, bool closed = false}) {
    if (loadProgress.value == null) return;
    _loadFailed = failed;
    _loadClosed = closed;
    loadProgress.value = null;
  }

  /// A [restoring] load reopens a saved tab; its page is not a new visit.
  Future<void> navigate(String text, {bool restoring = false});
  bool get canGoForward => false;
  Future<void> browserAction(String action) async {}

  /// Whether the `highlight` action of [browserAction] works here: it marks
  /// the selected text in yellow. Relay's menu by the selection also
  /// recolours and removes.
  bool get canHighlight => false;

  /// Desktop only. The tab's ad blocking, once its page has loaded.
  PageBlocking? get blocking => null;

  /// Desktop only. Whether the tab shows a PDF in the Mac's own PDF viewer,
  /// which takes [pdfActions] through [browserAction].
  bool get pdf => false;

  /// Desktop only. Whether the page shows an element fullscreen, such as a
  /// video. The element fills the page's own view, so in a split pane it
  /// fills that pane.
  bool get fullScreen => false;

  /// Desktop only. Shows the page on the whole screen, or stops; stopping
  /// also ends the page's fullscreen.
  Future<void> fillScreen(bool on) async {}
}

typedef PageFactory = PageSurface Function(
  PageSpec spec,
  void Function(bool manual) changed,
);

/// For a bug report: the loads each tab's ad blocker refused on its current
/// page, by the tab's index in [tabs] (null for a tab without blocking). A
/// page can break while it loads, before recording starts.
List<Json> adBlockReport(List<PageBlocking?> tabs) => [
  for (final (index, blocking) in tabs.indexed)
    if (blocking != null && blocking.blocked > 0)
      {
        'tab': index,
        'site': blocking.site,
        'on': blocking.on,
        'blocked': blocking.blocked,
        'loads': blocking.blockedLoads,
      },
];

/// Desktop only. A Browser tab's ad blocking (browser_ad_block.dart).
abstract interface class PageBlocking {
  /// The site the page is on, which blocking is turned on and off for; null
  /// on a page without one.
  String? get site;
  bool get on;

  /// How many loads were blocked since the page started.
  int get blocked;

  /// The addresses of the first loads blocked since the page started,
  /// without their query or fragment, for a bug report.
  List<String> get blockedLoads;

  /// Turns blocking off for [site], or on again, and reloads the page.
  Future<void> toggle();

  /// Desktop only (macOS). Call before the tab's main frame loads [url];
  /// false: the ad blocker refused it. On Windows filterWindowsRequests asks.
  Future<bool> navigating(String url);

  /// Desktop only. The page at [opener] opened this tab. For its first
  /// seconds a page that a popup or page rule names closes the tab through
  /// [close] instead of loading.
  void openedBy(Uri opener, void Function() close);

  /// Desktop only. This tab's page opened a tab in front of it. For a moment
  /// the page cannot send this tab to another site: a page that does both on
  /// one click moves its tab, out of sight, to an ad (a tab-under).
  void openedTab();

  /// Desktop only (macOS). Call when the tab's new document at [url] starts,
  /// or comes back from WebKit's back/forward cache.
  void started(String url);
  void dispose();
}
