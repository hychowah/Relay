# Flutter Windows test build

The user asked for a Windows version to try on 2026-11-21. Step 1 is a test
build with chat, tabs, app pages and Browser tabs. It changes R01's deferral
of a Flutter Windows build; the React page stays the Windows fallback until the
user decides otherwise.

## Decisions

- **WebView.** `webview_flutter` has no Windows implementation.
  `webview_all_windows` 1.5.2 (exact pin) renders WebView2 into a Flutter
  texture, so Relay's dialogs and overlays draw over pages, and it cancels
  every main-frame navigation until Dart allows it.
  `lib/windows_web_view.dart` maps the `webview_flutter` calls Relay makes
  onto it, so `web_page.dart` and the Mac path are unchanged. The package's
  native code was scanned for network endpoints (only the NuGet download of
  the WebView2 SDK at build time), not fully reviewed. Rejected:
  `webview_win_floating` (a native window over Flutter hides Relay's
  overlays), `webview_flutter_windows` (no navigation veto), moving all
  platforms to `webview_all` (would replace the Mac's WKWebView plugin that
  the Swift runner depends on).
- **Own HTML page.** WebView2 loads `loadHtmlString` content as a `data:`
  address, which the Browser's rule refused, so its start page never finished.
  The adapter reports it as `about:blank`, as WKWebView and Android do, and
  allows a `data:` main-frame load only right after Relay's own call.
- **Address rule after a page starts in Browser tabs** (the user's choice on
  2026-11-28, after a first-principles review). The package's check stops a
  load and starts it again as a plain address, which loses redirects, form
  data and the Referer (Package limits). Browser tabs do not set it: each
  address is checked as its page starts, a refused page is replaced by the
  blocked page. The package reports a page's start only after the page has
  replaced the one before, so a script read waits for the checks pending
  when it ends and is refused if a refused page or another site came in
  meanwhile, or the tab is no longer on the site checked when it was sent;
  its caller tries again. A refused private page may show for a moment; nothing from it
  reaches the app. The check never kept a request from being sent: WebView2
  sends a cancelled one anyway, and frames are not checked on any platform.
  App pages keep the package's check, which opens other sites in the system
  browser before they load.
- **Address rule checked twice in app pages.** The package lets the first
  load after Back, Forward or Reload through unasked, and a same-document
  move leaves that pass for any later load. So the adapter also asks the app's own check for every
  address a page starts or moves to, holds page events and channel messages
  until it passes, and replaces a refused page with a blank one that the app
  cannot read. In the Windows test the package asked every time (Back after
  `pushState` by script and by link, a back/forward cache Back, Reload), so
  this second check is tested only with a simulated unasked load.
- **Downloads** are on only for Browser pages, which save them through
  `browser_downloads.dart` as on the Mac; app and report pages save nothing.
  WebView2 marks saved files with Zone.Identifier (ZoneId=3); opening a
  download from the address bar keeps the tab's page (one probe on
  2026-11-28; the Windows test does not check either).
- **Page fullscreen** is WebView2's own: the page's element fills the web
  view, and the adapter passes its start and end to the Browser page. For a
  tab shown alone, `windows/runner/screen_fill.cpp` drops the window's frame
  and covers its monitor, as Chromium does, then puts the frame, place and
  size back. Escape is WebView2's own too.
- **App full screen** is F11, as in Chrome, and only F11: pages and their
  fullscreen already use Escape. WebView2 takes a page's keys in its own
  process, out of reach of Flutter and of the window, so `screen_fill.cpp`
  registers F11 as a hotkey while Relay is the active app, which reaches the
  window whatever has the keyboard and keeps that F11 from the page (a
  low-level keyboard hook was rejected: every key would wait on Relay). If
  another program holds F11, it does nothing. The window stays covered while
  either app full screen or a page's fullscreen wants it; F11 does nothing
  while a page's fullscreen alone covers the screen.
- **Relay's keys from a page.** Ctrl+Shift+F, Ctrl+Shift+B, Ctrl+T, Ctrl+`
  and Ctrl+0–9 reach Relay while a page has the keyboard, as on the Mac (bug
  report of 2026-12-06). WebView2 asks the host about every key pressed with
  Ctrl before the page gets it (`AcceleratorKeyPressed`); Relay's copy of the
  package keeps these keys from the page. `windows_web_view.dart` sends
  number presses, releases and cancellations to `TabKeys` and replays the
  other shortcuts through Flutter’s keyboard. A page showing
  something fullscreen keeps them, even in a split pane, where the Mac takes
  them.
- **Ad blocking** decides each Browser request in Dart through the
  package's request delegate (`rule_set.dart`): the package's own content
  rules stop at 256 and the lists hold over 100,000. WebView2 tells a
  request's kind only by its headers, so a request of unknown kind meets
  only rules without types. Relay's copy of the package
  (`flutter/packages/webview_all_windows`) blocks only Relay's marked
  refusal; a request it cannot pass to Dart, or answers itself, loads. A
  refused page load (a main-frame document) gets "204 No Content", which
  leaves the page before in place. WebView2's request event cannot tell a
  page load from a frame's, so Relay's copy of the package marks a document
  request whose address a main-frame NavigationStarting just named.
- **New tabs and popups.** A link a person opens in a new tab becomes a
  Relay tab (`watchWindowsNewTabs`); other new windows open in the same view
  (the package default). Either way the same address check covers them.
  WebView2 counts a window as sized only with both a width and a height.
  Only the new tab's ad blocker judges it by its opener; a window in the
  same view meets only the page rules.
- **Failed loads.** WebView2 ends a failed main-frame load on its own error
  page and reports the error before that page's "finished", which the
  adapter drops, so no Windows tab reads the error page as its page (an
  aborted connection, reported after it, is the exception).
- **VPN tabs** run in a second WebView2 browser with its own data folder
  (`WebView2 VPN` beside the app's) started with `--proxy-server` at the
  Relay backend and `--proxy-bypass-list=<-loopback>`, so every load,
  loopback ones included, goes to the backend's proxy, which also forwards
  plain http (Chromium sends it in absolute form, not as a tunnel). WebView2
  proxies only per browser, not per profile, and Relay's copy of the package
  adds that second browser. WebView2 ignores Chromium's
  `--force-webrtc-ip-handling-policy` (a STUN server still found Windows' own
  address), so a document-start script removes WebRTC in every frame
  instead. See the [Browser VPN plan](../browser-vpn/master-plan.md).
- **Data.** WebView2 keeps its data (sign-ins, cookies, cache) in
  `%APPDATA%\Relay\Relay Flutter\WebView2`, not beside the program, so a
  reinstall keeps it. App pages and Browser tabs share it.
- **Build.** `tools/build-windows` builds in a temporary copy on the Windows
  drive and installs to `relay.windowsApp`; machine paths live in local git
  config.

## Off on Windows

Everything behind `Platform.isMacOS`: the PDF viewer and its highlights,
popup windows, native selection, the chat's page capture, the
Safari user agent and in-app updates. Browser history and web page
highlights are on for Windows, from the same server records as the Mac;
neither is checked on Windows yet. Tab pictures, the tab hover card and tab
memory (**Show tab memory**, the hover card's memory line and **Tab limits**
memory unloading) are on too, from WebView2 (`windows_page_picture_test.dart`,
`windows_tab_memory_test.dart`). WebView2 offers most
of these (`takeScreenshot`, document-start scripts, popup events); each is a
later step if the trial goes well.

## Package limits

Measured on Windows with a loopback probe:

- WebView2 sends a page request even when its start is cancelled, so a
  refused private page is requested though never shown or read. The Mac rule
  never covered subresources either.
- In app pages, the package cancels every allowed load and starts it again
  as a plain address. A link request reaches the server twice: first with
  its Referer, then without. A form POST arrives as a GET without its body,
  so sign-in forms that post fail.
- Restarted at once, an allowed server redirect is dropped and the page stays
  as it was; 10 ms later it loads (25 of 25 on a loopback probe). Google's
  sign-in link is one, so YouTube's **Sign in** did nothing (bug report of
  2026-11-28). The adapter answers the check no sooner than 50 ms; on the
  internet that was not always enough (the installed build still failed), so
  Browser tabs no longer use the check.

- With the request delegate on, a page starting 200 image loads at once got
  94 of them (2026-11-28): the package answers HTTP 500 once more than 64
  wait for Dart. Its copy lets those load; then all 200 did.

From the package's code, not measured: a form posted to a new window opens
its address as a GET without its body; 307/308 redirects lose their body; a
cross-site link carries Strict same-site cookies like a typed address; a
page's own `history.back()` across documents adds a history entry.

## Evidence

- WSL: `flutter analyze` clean; 80 Flutter tests pass (they use fake pages).
- Windows: `flutter doctor` passes for Windows (Flutter 3.50.0, Visual Studio
  2022 17.9, Windows SDK 10.0.22621). Both Relay addresses answer from Windows.
- Windows release build (about 200 s) installed and run against the live
  backend on 2026-11-21, driven by window messages: the app list loaded;
  Research Web opened and sent its context to chat; a Browser tab showed its
  start page with an empty address bar, loaded example.com with its title and
  address, came back after a restart, and refused `192.168.0.1` through the
  address bar check.
- `tools/build-windows` ran end to end on 2026-11-28 from `main` at `e0bdc45`,
  with its two git config values set: it built in 138 s, replaced the
  earlier install and left no build folder. The app started, stayed up for
  two minutes with its window responding, and closed on a close signal.
  Nothing inside it was tried: the build holds the shell refactor, tab
  squeezing and reordering, the split pane controls and site icons, none of
  which has run on Windows. The user then used it and reported the YouTube
  sign-in bug; it was rebuilt the same day from `a1da50b`, which has the fix,
  and the user opened that build. Two more builds that day added downloads
  (`d1fece6`, which the user ran) and video fullscreen (`96835fa`, which the
  user ran). On 2026-11-29 a build from `c112a65` added F11 full screen, the
  after-start address check and ad blocking, and the user ran it; a build
  from `4cbb6ae` the same day added the VPN switch, is installed and was
  not started by the build session.
- `integration_test/windows_web_view_test.dart` passes on Windows (3 of 3
  runs on 2026-11-28). App pages: a link, a server redirect and loads after
  Back are refused and never shown, a simulated unasked load is replaced by
  the blocked page, an allowed redirect loads, and an attachment saves
  nothing. Browser pages: a redirect and a form post reach the server once,
  with the Referer and the form's data, and a private page reached by a link
  or a redirect ends on the blocked page with no message from it, and reads
  made every 20 ms meanwhile never return it; with the package's check put
  back, the redirect case fails. A read run in a private page before its
  start was reported depends on WebView2's event timing; the test cannot
  make it happen on purpose, so that refusal is checked only by reading the
  code.
- A probe set up like a Browser tab (downloads and fullscreen on, the
  Browser's address rule) reached Google's sign-in page from YouTube's
  **Sign in**, by a real mouse click through Flutter and by script, on
  2026-11-28. Finishing a sign-in is not checked, nor how long a refused page
  shows.
- `integration_test/windows_fullscreen_test.dart` passed 3 of 3 runs on
  Windows on 2026-11-28: a page cannot take fullscreen without a click; a
  click fills the pane, the window then covers the screen, and stopping or a
  real Escape ends it and gives the window back at its old size. In that test
  a click sent through Flutter within a few seconds of an Escape exit
  sometimes did not reach the page; real mouse clicks were not tried. Not
  tried in the installed app or on a real site such as YouTube.
  With F11 added it passed the same day: a real F11 covers the screen, a
  page's fullscreen ending inside it leaves it covered, F11 again gives the
  window back, and F11 during a page's fullscreen leaves nothing behind. The
  F11 hotkey passed 1 of 1 run, pressed while a page had the keyboard. Not
  tried in the installed app.
- `integration_test/windows_page_keys_test.dart` passed 1 of 1 run on
  2026-12-06 with Windows' Zhuyin input method on: from a page's text box,
  real Ctrl+1, Ctrl+T and Ctrl+Shift+B reached Relay and not the page, a
  page's fullscreen kept Ctrl+T, and Ctrl+Shift+F opened the tab search,
  which then got the typing. Two earlier runs failed in the test's own
  typing check, before any of Relay's keys. Not tried in the installed app.
- `integration_test/windows_tab_memory_test.dart` passed 2 of 2 runs on Windows
  on 2026-12-14: empty read reported Relay's memory; light (9 MB), heavy with
  a 200 MB allocation (210 MB) and a VPN tab in a second WebView2 environment
  (9 MB) mapped to three distinct renderer PIDs with a 1.1–2.1 ms mean reading
  cost across 50 reads; disposing the heavy tab omitted it cleanly while the
  remaining tabs kept reporting. Not tried in the installed app.
- Unverified: page dialogs, typing in pages, sign-ins surviving a reinstall,
  and sending a chat message.
- Cross-device chat and tabs: source only. 107 server and 80 Flutter tests
  pass. The backend was deployed and Stable 0.0.17 published with them on
  2026-11-23; no run across both devices has been made.

## Next

On 2026-11-23 the user said they are not testing Windows for now; items 1
and 3 wait for that.

1. With Stable 0.0.27 on the Mac and the Windows app built on 2026-11-29
   (`4cbb6ae`), check on the Mac and Windows: the
   chat opened last on one device opens on the other when it comes to the
   front, a new unsaved chat is not pulled back, and **Open Mac's tabs here**
   copies the Mac's tabs once. Also check Browser history and highlights on
   Windows.
2. Ask the user how old device cards go away: a device that reinstalls gets a
   new id, and its old tabs stay on the server, outside Stored data.
3. User trial on Windows: chat, each app, a page confirm dialog, a Browser
   tab unloading after 30 minutes off screen, YouTube fullscreen alone and in
   a split pane (page fullscreen, asked for on 2026-11-28 and installed), and
   F11 full screen (asked for the same day; not installed yet)
   and the unverified items above. Also YouTube's **Sign in** through to a
   signed-in page (Google may refuse sign-in inside WebView2), and how long
   a refused private page, such as `192.168.0.1` reached by a link, shows.
4. Port the other Mac-only features the user wants, starting with page
   capture.
   Before repeated rebuilds, keep one build folder on the Windows drive so
   builds are incremental.
