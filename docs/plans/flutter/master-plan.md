# Flutter main client
Status: active

## Scope and authority

Develop new client features in Flutter for the MacBook. Its baseline is merged
into local `main`. The [client platform decision](../prototype/phases/phase-01/decisions/0002-client-platform.md)
records the Windows fallback, Android goal and scope of future platform trials.

Keep model credentials, provider switching, VPN checks, conversations and tools
on WSL. Browser websites use the Mac network. Research's agent operations are
read-only.

## Implementation

Flutter owns tabs and chat; official system WebViews render apps and public pages.
`PageSurface` separates native view lifetime from workspace/context policy.
The existing v2 bridge runs in an app-owned iframe; saved reports use the existing
v1 bridge. Preserve device/window/view-token/generation checks and manual
interruption. Browser connects to Relay via an outbound WebSocket.
The client registers its app-control channel on hosted app views. Tabs retain views until closed.

The [Flutter README](../../../flutter/README.md) describes what the client does.

`server/runtime.ts` shares the existing harness/provider lifecycle between the
web and Flutter deployments. Provider settings are imported once into Flutter's
private runtime. Subsequent changes apply only to that deployment.

The Mac updater uses an ad-hoc-signed, outside-App-Store bundle. The host is no
longer App Sandbox restricted so it can replace its own bundle. Download
verification and native replacement remain separate; replacement keeps the
previous bundle until the new version starts.

The workspace uses compact tabs and grouped menus. Chat keeps model, thinking
and page context controls in the composer, with history and new chat in the
header. Replies group activity, Markdown and saved sources by turn.

## Running environment

Flutter 3.50.0 / Dart 3.14.0, pinned dependencies. Bundle identity:
`app.relay.flutterExperiment`. Building a package does not replace the installed
app. The backend entry is `server/index.ts`; it listens on 3250.
Research is registered at its own server with
`trustedNative: true` for PDF embedding, and its launcher allows the Flutter
origin. SDK locations, the Mac build setup, services and addresses are in the
local machine notes named in AGENTS.md. The [development guide](../../development.md) holds build, test
and publication commands.

## Evidence and remaining checks

Baseline native checks passed tab retention, Browser reads, Room and Research
navigation and highlights, a real DeepSeek Browser→Research comparison, and
conversation history and Trash. The user confirmed the original prototype
works. Chromium checks pass v2 presentation and v1 Research source reopening
and highlights. The native workflow test (Browser read, Research reads and
presentations, retained tabs, conversation lifecycle, one real DeepSeek
request) last passed against the deployed backend before Stable 0.0.8; it has
not been rerun on 0.0.20 to 0.0.28. Native tests render frames themselves in an occluded window.

The Mac replacement helper and the Dart installer each passed on an isolated
signed fixture app, including relaunch and a preserved draft. Neither
replaced the installed user app. Updates download only changed files (about
7.3 MB instead of the 20.4 MB ZIP); on 2026-11-19 the Mac updated one
`small-updates` build to the next this way. The updater's leftover removal
(replaced apps, old receipts, old downloads) has a WSL test; no installed build
has run it yet. For setup and publishing, see
[Publish the Flutter app](../../development.md#publish-the-flutter-app).

Public-page guards cover top-level navigation. webview_flutter 4.14.1 lacks
subresource interception, a download API and separate data stores; Browser
downloads go through `BrowserDownloads.swift` on the Mac and webview_all_windows'
download API on Windows. JavaScript channel access from sandboxed subframes, PDF rendering in WKWebView and behavior
on physical Android devices remain unverified. The [platform decision](../prototype/phases/phase-01/decisions/0002-client-platform.md)
records supported platforms and the Windows constraint.

The motion and comment changes passed an isolated Mac test of chat toggling,
tabs and menus with a retained WKWebView; the window was occluded, so
smoothness was not judged. Everyday restoration has WSL tests
(saving tabs as they change, an offline start, Reconnect, the chat panel), and
the user confirmed the `restore-state` preview on the Mac. A tab whose app is
stopped and a website sign-in surviving a restart remain unconfirmed.
Restoring tabs adds every saved tab and shows the last active one at once; a
tab the user picks meanwhile stays selected, and the conversation loads
without waiting for the tabs. Since 2026-12-02 (the user's choice: loading
every tab at start was too costly) only the shown tab, or its split's panes,
loads; the rest wait unloaded, on every platform and for app tabs too. Each
WKWebView starts loading when its page is created, before it is shown.

On 2026-11-19 the [UI smoothness suite](../../development.md#measure-the-clients-performance)
held 57–60 fps on the MacBook Neo (60 Hz), with waits up to 117 ms on tab
switches; WebKit presentation is unmeasured. Stress runs found no Relay
leak, but with 10,000 messages nearly every one-second poll causes a visible
frame wait. The installed app reached about
3.3 GB after 1.2 h, about 90% in WebKit with one page at 1.5 GB, on an 8 GB Mac
already using 6–7 GB of swap.

Current state. Stable 0.0.28 (`b2caa25`) was published from `main` on
2026-12-17, at the user's request; the commit
history has what each release adds. Of 0.0.24 the user said "all seeems
working" (2026-12-03) after trying the test build `tab-search`; which of
Next's Mac checks that trial covered is not recorded, so they stay open. Closing VPN-tab connections when
NordVPN drops is untested with a real drop. Since 2026-12-07 one service
(`relay-app`) serves the app and the web page; the old web page unit is
disabled. It answers only requests that name its own address
(`RELAY_ORIGIN`), and the host page frames only app pages; curl from WSL and
from Windows gave 200 there and 403 for a foreign Host.

The user's own reports. Of 0.0.19's test build they said it all works well,
without testing unloading, and wrote "confirm file picker is working"
(2026-11-24; build not recorded), read as a report that it works; which Next
checks they made is not recorded. On 2026-11-26 they tested Stable 0.0.21 on
the Mac and reported no problems: quitting and reopening with a Browser tab
and two or more app tabs brought back the window, tabs and chat panel, the
last active tab first and the chat history without waiting; chat and app tabs
loaded under the Host check; the split tab, night mode, the YouTube transcript
pane and Reports worked. Asked about details they had not named (hidden tabs
finishing within the 20 s limit; the transcript pane's following, seeking,
pausing and ads; split-tab dividers and per-pane address bars; night mode
following a live macOS switch; Reports' whole-window screenshot), they
answered "all ok".

Browser popups (desktop only): webview_flutter_wkwebview 3.27.2 loaded a
page's new window into its opener, breaking sign-in popups. A forwarding UI
delegate in the Mac runner now opens sized new windows as child popups;
others, and Cmd- or middle-clicked links, open new Relay tabs.
`npm run test:mac -- new_pages_test.dart` checks this with real WKWebViews,
and `video_fullscreen_test.dart` checks video fullscreen.

## Next

- Desktop: trial **Address switching (experimental)**; Mac link clicks uncompiled: run `new_pages_test.dart`.

1. Check on the Mac that the first start of a Stable build removed the update
   folders beside the app and the older downloads (first asked of 0.0.21), and
   check **Updates** build times.
2. Republishing a test build's name leaves its earlier ZIP in the release
   folder on WSL. Remove it at publish time if that folder grows.
3. Review Stable 0.0.28 on the Mac: the panel, tab and menu transitions and
   text selection. Compare any reported hitch with a fresh `npm run perf:ui`. Region capture selecting inside the active tab and sent
   screenshots shown again in reopened chats (Stable since 0.0.9; widget and
   service tests only) are unverified when dragging over a live WKWebView and
   when loading a saved screenshot. For the capture animation (Stable 0.0.17),
   check that the flash and the flight to the composer run smoothly over a real
   page and that the thumbnail takes over without a jump. A real Claude image
   reply, a Research PDF on the device and Stop during a presentation are
   unverified.
4. On the Mac, check that a hidden tab's page cannot open the file chooser and
   that the chooser names the asking site.
5. After each Flutter upgrade, re-run `hover_redraw_test.dart` on the MacBook
   Neo for hover jumps on redraw (111e7ca, Stable 0.0.20, passed 2026-11-26).
   Verify [Skia](../../development.md#temporary-macos-renderer-workaround) on Mac.
   Revisit Impeller after Flutter's fix.
6. The native workflow's Browser step loads a public shop page that sometimes
   answers slowly or with 429. Point it at a steadier page if that recurs.
7. YouTube on the Mac. Check that opening a video updates the Browser address,
   tab title and Back button; only a faked web view tests this. Ask the real
   agent about a short and an hour-long video, and note how long
   `browser.transcript` takes in WKWebView against its 7-second limit; its
   page script passed against live YouTube only in headless Chromium with a
   Safari user agent. Try YouTube fullscreen alone, in a split pane and
   embedded in another site, then leave macOS fullscreen by hand: the tab strip
   and chat must return. A video in a sign-in popup must fill only the popup; a
   popup opened with `noopener` has no opener, so it would still reach the
   tab's fullscreen. Restarting an embedded player within 5 s of leaving needs
   a page click. 0.0.15 filled the page, not YouTube's video (user report);
   0.0.16's fix passed Mac probes alone and in a split.
8. Apps and tabs on the Mac. Check that an app added to the live apps file
   appears in the app picker without Reconnect, and that a removed one leaves
   its open tab in place (service and widget tests cover this). Check that Analysis Web,
   registered as trusted, shows the confirm dialog of **Start analysis**,
   titled with the page's host, and that OK starts the analysis and Cancel does
   not (page alert and confirm dialogs are tested only with a faked web view).
   Try **Newest tab first** with real pages open: clicking a tab, a new tab, an
   app opening and an agent opening a tab should each slide that tab smoothly
   to the left end while the others move right, also when the strip is
   scrolled (only widget tests cover the order and the slide).
9. In Stable 0.0.14, sign in to figma.com with **Continue with Google**: the
   popup shows its host, closes itself and leaves Figma signed in. Close a tab,
   and the main window, with a popup open.
10. Next smoothness work: an unchanged poll is no longer decoded or redrawn
    (the user confirmed the idle hover stopped jumping), but a changed one
    still decodes the whole conversation on the UI thread. Decode large bodies
    off the UI isolate. Check with `npm run perf:ui` and `npm run perf:stress`.
11. On 2026-11-23 a hidden Figma tab held 1.1 GB. The user chose to unload
    Browser tabs after 30 silent minutes off screen (a model may choose later),
    accepting that this loses unsent typed text and closes the tab's popups.
    Check on the Mac: a hidden page unloads, its process exits (`npm run
    perf:mem`), and it reloads at its address; tab hover cards show the page
    and its memory. **Tab limits** (off by default): past most loaded tabs
    or, on desktop, most memory, the oldest-used tab unloads; past most open
    tabs (2026-12-17) it closes, unless shown, split, playing or numbered.
    Widget tests only; check on the Mac that the oldest tab unloads and its
    process exits, an app tab reopens its view, and a lower open-tab cap
    closes only the oldest tabs.
12. Browser history is in Stable 0.0.16 and on the live
    backend. Check on the Mac: one titled entry per redirect or reload;
    instant, clickable suggestions; a restored tab's page is not counted
    again; one title per visit; inline fill-in (none after paste; Right+Enter
    opens real URL) and first-click select-all.
13. The PDF viewer and highlights passed `npm run test:mac --
    pdf_viewer_test.dart` on 2026-11-20. By hand on the Mac: drag-select in
    an arXiv PDF, click chat and send (the question must carry the
    selection), and open **Stored data**. Unverified: a password-protected
    PDF. Why 0.0.16 lost the selection is unknown; embedded PDFs still use
    that path. `highlight_clicks_test.dart` passed on the MacBook Neo on
    2026-11-26, one run; in Stable 0.0.18, make the development
    guide's by-hand highlight checks and check drag smoothness, then mark the
    2026-11-23 report solved.
14. Form filling (`browser.form`, `browser.fill`; desktop only) has passed only
    Chromium and WSL tests. On the Mac, in Stable 0.0.27, ask the real agent
    to fill a test form in WKWebView: the outlines show, the page scrolls to
    the first field, a React form takes the values and Relay does not submit.
    A fill aimed at a hidden tab, or made while the conversation is expanded,
    must be refused, and hidden fields must not be listed. Also share a test
    folder holding a PDF in **Shared folders** and have the real provider
    search and read it; the server changes for it are live since 2026-11-26
    ([decision 0003](../prototype/phases/phase-01/decisions/0003-shared-folders-and-form-filling.md)).
15. Split panes and tab strip, covered only by widget tests (Stable 0.0.22 and
    0.0.23). Over real pages on the Mac, check that one click on a dimmed
    pane's button works (each pane's title row has **Show another tab here**
    and **Remove from split view**), that the pane's tab search opens above a
    web page, takes the keyboard and its list takes clicks and scrolls with
    tens of tabs, how the title row looks, and that a tab dropped in a
    pane's middle takes its place. With a real mouse, drag a tab along the
    strip and check that it follows, the others make room and the order
    survives a restart; open enough tabs to check that narrow chips read well,
    the end counters' lists pick and close tabs, and the wheel and a
    trackpad swipe move along the strip one tab at a time.
16. Site icons in Browser tabs have passed only widget, Chromium and WSL tests
    (17 of 18 common sites gave a drawable icon). On the Mac, check icons in
    the strip, a pane's title and the tab search's list, the globe for a
    site without one, an unloaded tab keeping its icon, and a VPN tab's lock
    and icon arriving through the VPN, also for a plain-http icon (unverified
    that URLSession tunnels http through the CONNECT proxy). On the Mac and
    Windows, quit with several tabs: after a restart, the tabs not yet loaded
    show their icons (kept in the `tab-icons` support folder; WSL tests only).
17. Browser downloads passed `browser_downloads_test.dart` on the second Mac
    and `windows_web_view_test.dart` on Windows on 2026-11-28; both mark saved
    files as downloaded (quarantine, Zone.Identifier). Unverified: **Show**, and
    a VPN tab's download route. On the Mac a download started inside a frame of
    a page never starts. A download from a clicked link still clears the
    agent's comment card and leaves fullscreen, as a new page would.
18. Ad blocking passed only synthetic rules on the devices. The backend serves
    the rules since 2026-11-29: try real sites on Windows (the build of that
    day) and, in Stable 0.0.27, on the Mac (count, off switch, broken sites),
    time the MacBook's first compile (about 45 s on the second Mac), and
    measure the Windows hiding script on pages with many frames.
19. In Stable 0.0.27 on the Mac, with a page open, type an address with
    spaces in the search box: the spaces must arrive (report of 2026-12-01
    on the old address field). The stray letter that a test's queued keys
    left there after a key pressed on a page did not appear with real
    typing: the user tried it on 2026-12-02 ("no bug it seems"; build unstated).
20. Starting with saved tabs loads only the shown tab (WSL tests only). On
    the Mac, quit with many tabs, a Room tab and a saved report: check that
    only the shown tab's web process starts, that the others show their names
    and load on a click, and that tab search finds an unopened tab by title
    and by meaning while the backend kept running. Check Android once built.
21. Opening links in new tabs passed only scripted and Flutter test clicks
    (`new_pages_test.dart` on the second Mac, `windows_new_tabs_test.dart`).
    In a build on the Mac, check Cmd-click and middle-click open a tab behind,
    Cmd-Shift-click a shown one, and the link menu's **Open Link in New Tab**;
    on Windows, Ctrl-click and the menu's **Open link in new tab**.
22. Saved tab pictures, now 1000 px wide on macOS and Windows, passed WSL
    tests with fake pages, `windows_page_picture_test.dart` on Windows and
    `tab_memory_test.dart` on the Mac. In a build on each, leave a few tabs,
    then check their files in the app's `tab-pictures` folder: not blank,
    about 50 to 150 KB, and none for a login page or VPN tab. An unloaded
    tab's hover card, up to half the window, and the tab search's picture
    beside the list show the picture after a restart, with the page on
    screen dimmed behind it and clear again once it goes; a tab opened behind
    and unloaded before it was shown may have none. On Windows, also open a
    PDF tab and note whether its picture is blank.
23. The toolbar's one search box, in place of the Browser's address field,
    passed only WSL tests. In a build on the Mac and on Windows, check that a
    click on a Browser bar's address, and Cmd+L or Ctrl+L also from a page,
    open the box with the address selected; that Esc and Enter give the page
    the keyboard; that Option+1 and Alt+1 open a tab without typing a
    character, that Windows lets Alt+Shift+1 through with Zhuyin on and still
    types the next key after Alt alone, that a tab and its visited page count
    as one page, and that the first letter typed with many tabs open does not
    pause.
24. Tab search picks passed only WSL tests. In a build on the Mac, pick one
    of several sites that match a word: next time, also after a restart, it
    lists first for that word and its first letters. As picks build up, ask
    the user whether one- or two-letter searches still list what they expect.

Browser isolation and PDF checks remain open. See the [Windows](windows.md) and [Android](android.md) test builds.
