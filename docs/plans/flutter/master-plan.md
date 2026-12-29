# Flutter main client
Status: active

## Scope and authority

Develop new client features in Flutter; the MacBook leads. The [client platform decision](../prototype/phases/phase-01/decisions/0002-client-platform.md)
records the Windows fallback, the Android goal and the scope of platform
trials. The [Windows](windows.md) and [Android](android.md) plans hold those
builds' own decisions and checks.

Keep model credentials, provider switching, VPN checks, conversations and tools
on WSL. Browser websites use the Mac network. Research's agent operations are
read-only.

The [Flutter README](../../../flutter/README.md) describes what the client
does, the [architecture map](../../architecture.md) says where its code lives,
and the [development guide](../../development.md) holds building, testing,
measuring and publishing. Commit history has what each release adds. This plan
holds only what those do not: the decisions, the limits that are true now, and
the checks still open. A new behavior is described in the README and gets a
line here only when it is a new decision or an open check.

## Decisions

- Flutter owns tabs and chat; official system WebViews render apps and public
  pages. Preserve the device, window, view-token and generation checks, and
  manual interruption.
- The v2 bridge runs in an app-owned iframe; saved reports use the v1 bridge.
  Browser connects to Relay through an outbound WebSocket.
- One service (`relay-app`) serves the app and the web page since 2026-12-07.
  It answers only requests that name its own address (`RELAY_ORIGIN`), and the
  host page frames only app pages.
- Bundle identity: `app.relay.flutterExperiment`. Building a package does not
  replace the installed app. The updater's rules are in
  [Publish the Flutter app](../../development.md#publish-the-flutter-app).
- Research is registered with `trustedNative: true` for PDF embedding, and
  its launcher allows the Flutter origin.
- Starting with saved tabs loads only the shown tab, or its split's panes; the
  rest wait unloaded, on every platform and for app tabs too (the user's
  choice, 2026-12-02: loading every tab at start was too costly).
- A Browser tab unloads after 30 silent minutes off screen (the user's choice,
  2026-11-23, after a hidden Figma tab held 1.1 GB; a model may choose later).
  The user accepted that this loses unsent typed text and closes the tab's
  popups. **Tab limits** are off by default.
- The Mac uses [Skia](../../development.md#temporary-macos-renderer-workaround);
  revisit Impeller after Flutter's fix.

## Limits

- Public-page guards cover top-level navigation only. webview_flutter 4.14.1
  lacks subresource interception, a download API and separate data stores;
  Browser downloads go through `BrowserDownloads.swift` on the Mac,
  webview_all_windows' download API on Windows and `BrowserDownloads.kt`
  on Android.
- Unverified: JavaScript channel access from sandboxed subframes, and PDF
  rendering in WKWebView. Browser isolation and PDF checks remain open.
- On the Mac a download started inside a frame of a page never starts. A
  download from a clicked link clears the agent's comment card and leaves
  fullscreen, as a new page would.
- Memory: the installed app reached about 3.3 GB after 1.2 h, about 90% in
  WebKit with one page at 1.5 GB, on an 8 GB Mac already using 6–7 GB of swap.
  Stress runs found no Relay leak.
- Smoothness: on 2026-11-19 the [UI smoothness suite](../../development.md#measure-the-clients-performance)
  held 57–60 fps on the MacBook Neo (60 Hz), with waits up to 117 ms on tab
  switches. WebKit presentation is unmeasured. With 10,000 messages nearly
  every one-second poll causes a visible frame wait. Native tests render
  frames in an occluded window, so they do not judge smoothness.
- The native workflow test last passed before Stable 0.0.8 and has not been
  rerun on 0.0.20 to 0.0.30.
- The Mac replacement helper and the Dart installer passed only on an
  isolated signed fixture app; the updater's leftover removal has only a WSL
  test.
- Unconfirmed after a restart: a tab whose app is stopped, and a website
  sign-in. Closing VPN-tab connections when NordVPN drops is untested with a
  real drop.

## What the user has tried

Stable 0.0.30 was published on 2026-12-29 at the user's request. On
2026-11-26 the user tested Stable 0.0.21 on the Mac and reported no problems
with restoring the window, tabs and chat, the split tab, night mode, the
YouTube transcript pane and Reports. Asked about hidden tabs finishing within
the 20 s limit, the transcript pane's following, seeking, pausing and ads,
split-tab dividers and per-pane address bars, night mode following a live
macOS switch and Reports' whole-window screenshot, they answered "all ok". Of
0.0.19's test build they said it all works well, without testing unloading,
and wrote "confirm file picker is working" (2026-11-24), read as a report
that it works. Of 0.0.24 they said "all seeems working" (2026-12-03) after
trying the test build `tab-search`. Which of the checks below those trials
covered is not recorded, so the checks stay open.

## Next

Work:

- Trial **Address switching (experimental)** after Mac `new_pages_test.dart`
  passes.
- Smoothness: a changed poll still decodes the whole conversation on the UI
  thread. Decode large bodies off the UI isolate, and check with
  `npm run perf:ui` and `npm run perf:stress`.
- After each Flutter upgrade, re-run `hover_redraw_test.dart` on the MacBook
  Neo for hover jumps on redraw, and verify Skia on the Mac.
- Republishing a test build's name leaves its earlier ZIP in the release
  folder on WSL. Remove it at publish time if that folder grows.
- The native workflow's Browser step loads a public shop page that sometimes
  answers slowly or with 429. Point it at a steadier page if that recurs.

Checks. Each names behavior that only widget, WSL or scripted tests have
covered. It closes when it is seen working in a build, on the Mac unless it
says otherwise:

1. **Updater.** The first start of a Stable build removed the update folders
   beside the app and the older downloads; **Updates** shows build times.
2. **Stable review.** Panel, tab and menu transitions and text selection;
   compare a reported hitch with a fresh `npm run perf:ui`. Region capture
   dragged over a live WKWebView; a saved screenshot shown again in a reopened
   chat; the capture's flash and flight to the composer over a real page, the
   thumbnail taking over without a jump. A real Claude image reply, a Research
   PDF on the device, and Stop during a presentation.
3. **File chooser.** A hidden tab's page cannot open it, and it names the
   asking site.
4. **YouTube.** Opening a video updates the address, tab title and Back
   button. Ask the real agent about a short and an hour-long video and time
   `browser.transcript` against its 7-second limit (its page script passed
   against live YouTube only in headless Chromium with a Safari user agent).
   Fullscreen alone, in a split pane and embedded in another site, then
   leaving macOS fullscreen by hand: the tab strip and chat return. A video
   in a sign-in popup fills only the popup; one opened with `noopener` would
   still reach the tab's fullscreen. Restarting an embedded player within 5 s
   of leaving needs a page click.
5. **Apps.** An app added to the live apps file appears in the picker
   without Reconnect, and a removed one leaves its open tab. Analysis Web,
   registered as trusted, shows a confirm dialog for **Start analysis**, titled
   with the page's host; OK starts it and Cancel does not.
6. **Newest tab first.** With real pages, a clicked, new, app-opened or
   agent-opened tab slides smoothly to the left end, also when the strip is
   scrolled.
7. **Sign-in popup.** On figma.com, **Continue with Google**: the popup shows
   its host, closes itself and leaves Figma signed in. Close a tab, and the
   main window, with a popup open.
8. **Unloading and tab limits.** A hidden page unloads, its process exits
   (`npm run perf:mem`) and it reloads at its address; hover cards show the
   page and its memory. With **Tab limits** on, the oldest tab unloads and its
   process exits, an app tab reopens its view, and a lower open-tab cap closes
   only the oldest tabs.
9. **Browser history.** One titled entry per redirect or reload; instant,
   clickable suggestions; a restored tab's page is not counted again; one
   title per visit; inline fill-in (none after paste; Right+Enter opens the
   real URL) and first-click select-all.
10. **PDF and highlights.** Drag-select in an arXiv PDF, click chat and send:
    the question carries the selection; open **Stored data**. A
    password-protected PDF is unverified. Why 0.0.16 lost the selection is
    unknown, and embedded PDFs still use that path. Make the development
    guide's by-hand highlight checks and check drag smoothness, then mark the
    2026-11-23 report solved.
11. **Form filling** (desktop only) **and shared folders**
    ([decision 0003](../prototype/phases/phase-01/decisions/0003-shared-folders-and-form-filling.md)).
    The real agent fills a test form in WKWebView: the outlines show, the page
    scrolls to the first field, a React form takes the values and Relay does
    not submit. A fill aimed at a hidden tab, or made while the conversation is
    expanded, is refused, and hidden fields are not listed. Share a test
    folder holding a PDF, and have the real provider search and read it.
12. **Split panes.** Over real pages: one click on a dimmed pane's button
    works; the pane's tab search opens above a web page, takes the keyboard,
    and its list takes clicks and scrolls with tens of tabs; the title row
    looks right; a tab dropped in a pane's middle takes its place.
13. **Tab strip.** With a real mouse, a dragged tab follows, the others make
    room and the order survives a restart; narrow chips read well; the end
    counters' lists pick and close tabs; the wheel and a trackpad swipe move
    one tab at a time.
14. **Site icons.** Icons in the strip, a pane's title and the tab search's
    list; the globe for a site without one; an unloaded tab keeps its icon; a
    VPN tab's lock, its icon arriving through the VPN, also for a plain-http
    icon (unverified that URLSession tunnels http through the proxy). On the
    Mac and Windows, tabs not yet loaded after a restart show their icons.
15. **Downloads.** **Show**, and a VPN tab's download route.
16. **Ad blocking.** Real sites on Windows and on the Mac (count, off switch,
    broken sites); the MacBook's first compile time (about 45 s on the second
    Mac); the Windows hiding script on pages with many frames.
17. **Search box typing.** An address typed with spaces, with a page open,
    arrives with its spaces (report of 2026-12-01).
18. **Start with saved tabs.** Quit with many tabs, a Room tab and a saved
    report: only the shown tab's web process starts, the others show their
    names and load on a click, and tab search finds an unopened tab by title
    and by meaning while the backend kept running. On Android too.
19. **Links in new tabs.** Cmd-click and middle-click open a tab behind,
    Cmd-Shift-click a shown one, and the link menu's **Open Link in New Tab**
    works; on Windows, Ctrl-click and **Open link in new tab**.
20. **Tab pictures** (Mac and Windows). Leave a few tabs, then check the
    files in the app's `tab-pictures` folder: not blank, about 50 to 150 KB,
    none for a login page or a VPN tab. After a restart an unloaded tab's
    hover card and the tab search's picture show it, with the page on screen
    dimmed behind and clear again after; a tab unloaded before it was ever
    shown may have none. On Windows, note whether a PDF tab's picture is
    blank.
21. **Top bar and search box** (Mac and Windows). The bar follows the selected
    pane; a click on the pill, and Cmd+L or Ctrl+L also from a page, open the
    box with the address selected; Esc and Enter give the page the keyboard;
    Option+1 and Alt+1 open a tab without typing a character; on Windows the
    next key after Alt alone still types; a tab and its visited page count as
    one page; the first letter typed with many tabs open does not pause.
22. **Tab search picks.** Pick one of several sites that match a word: next
    time, also after a restart, it lists first for that word and its first
    letters. As picks build up, ask the user whether one- or two-letter
    searches still list what they expect.
