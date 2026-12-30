# Flutter Android test build

The user asked for Android work on 2026-11-30. Step 1 is a test
APK of the existing client for a phone: chat, tabs and app pages, with the
phone layout below 900 px wide, where chat is a sheet over the page (R01).

## Decisions

### Build

- **Build on WSL**, beside the running services, under memory and CPU caps
  and with a small Gradle heap ([development guide](../../development.md#android-test-build)).
- **One test APK**: a release build for 64-bit ARM, signed with this PC's
  debug key and installed by hand. A release key, an app store and an
  Android updater wait until a phone build is worth keeping.
- **Android code only where a page needs it.** The client checks for macOS
  or Windows before each desktop feature, and every plugin it uses has an
  Android version.

### The bar and the layout

The [client guide](../../../flutter/README.md#chat) describes the bar, its
lists, reload and Tools.

- **No bar over the page while idle** (the user's choice, 2026-11-30, after
  the "Open conversation" bar covered the bottom of the screen). With chat
  closed, narrow layouts show only a slim progress line with Stop while the
  agent works (R20); a tap on it opens chat.
- **One bar for the right thumb** (the user's choice, 2026-12-17, after a
  design sample; it replaced the bottom toolbar and Browser bar of
  2026-12-05). One 60 px bar below the page (`PhoneBar`). Lists that open
  upward read from the bottom, a New tab toggle replaces Ctrl, and Tools'
  tiles fill from the bottom row up, so every pick stays in the lower half
  of the screen. Not built: swipes on the bar, an unread dot on Chat, Close
  all.
- **Previous tab and reload** (2026-12-19). The previous-tab button works
  as Ctrl+` on the desktop. On every tab switch the page slides in from the
  right with the pill (the user's request, 2026-12-21), with no motion where
  the phone asks for less.
  A reload gives an app tab a new page that reopens its view. The user
  chose option B of the reload design: the pill's fill, the spinner and the
  line, an app's faded picture, and Try again when an app's reload fails.
  The user also chose that a loaded Browser page whose reload fails keeps
  the web view's error page, its pill saying "Didn't reload".
  An app that did not open the first time offers the same ways to load it,
  and a failed tab on screen loads by itself once Relay answers again
  (2026-12-22, after the user's report of a tab stuck on a network failure).
- **Full screen** (the user's request, 2026-12-05) in Tools → Appearance,
  saved on the phone, hides the
  status bar only; the navigation bar stays. The window hides the bar itself
  (`StatusBar.kt`): Android ignores Flutter's `SystemChrome` modes in an app
  that targets SDK 36. The page then takes the bar's place, under the
  camera's cutout too.
- **The bar hides while reading** (the user's request, 2026-12-19, after
  Chrome and Edge). A scroll down of the shown page slides the bar away; a
  scroll up, the page's top, another tab or chat alone brings it back, and
  the open search holds it. It slides after 90 px of scrolling one way,
  since resizing a native web view on every frame would be jerky
  (`phone_bar_hiding.dart`). Only the
  page's own scrolling counts, as in Chrome: an app tab scrolls inside its
  frame, so there the bar stays.
- **Back goes back** (the user's choice, 2026-12-05, after the back gesture
  left the app from any page; the search added at the user's request,
  2026-12-22). Back closes the open search, then an open chat sheet, then
  goes back in the shown Browser page or
  [connected app](../app-back/master-plan.md); with nothing to go back to,
  Android leaves Relay.

### Pages

- **Pages as native layers** (2026-12-02, after the user said the app
  "seems run quite laggy, it is like with low frame rate"). By default the
  web view drew each page into a texture that Flutter copied. The manifest
  turns on Hybrid Composition++ (`EnableHcpp`), which shows the web view as a
  native layer on Android 14 and later with Vulkan; other phones keep the old
  way. One short recording of each (2026-12-29): without native layers, frames
  came late every second and the page got about half as many finger moves a
  second; with them, swipes drew mostly near the screen's rate.
- **Nothing drawn under the Save report dialog** (2026-12-25, after the
  user's screenshot of the page showing through its foot). The dialog's form
  is a second native layer. Flutter 3.50.0 cuts a native layer's whole
  rectangle out of what it drew above the layers below, even the part
  scrolled out of view (`external_view_embedder_2.cc`). So the dialog covers
  the window (`showReportDialog`) and the tab stays loaded but is not drawn
  once the dialog has faded in, normally before its form loads. It closes
  without a fade, which would draw the tab under the form again.
  Another native page opened over a tab needs the same.
- **Hidden tabs unload as on the desktop** (the user's choice, 2026-12-05):
  a Browser tab hidden and silent for 30 minutes, and the oldest tab past
  the **Tab limits…** count. There is no memory limit on Android: the
  WebView may run every page in one sandboxed process, so no page's memory
  can be read.
- **VPN tabs per tab, as on the desktop** (the user's choice, 2026-12-02,
  over one switch for the whole app). How they work, and what is
  unverified, is in the [Browser VPN plan](../browser-vpn/master-plan.md)
  (phase A).
- **File inputs open the system picker** (2026-12-01, after the user found
  that attaching or uploading a file did nothing). Android's picker grants
  access to the picked files only, so Relay asks for no storage permission.
  Taking a photo from the input would need the camera permission and is
  left out.
- **Sign-in popups over the page** (2026-12-12, after the user's report
  that signing in to a site with Google stuck on a blank page). The WebView
  plugin loaded every window a page opens in the page's own tab, so Google's
  last page had no opener to hand the sign-in to. A sized window, as sign-in
  pages open, now shows over the app as a popup joined to its page, as on
  the Mac (`BrowserPopups.kt`): a bar names its site and has Close, and the
  page's `window.close()` or back closes it. It takes its tab's route, and
  the Browser's address rule closes it on a refused page; the page has
  begun loading by then, since stopping the load could cut the popup from
  its opener. Other new windows still load in the tab.
- **Chrome user agent on Browser tabs** (2026-12-13, after the user's
  report that `centralfield.com` showed an outdated-browser warning).
  Android's WebView adds `; wv` and `Version/4.0` to Chrome's user agent,
  and some sites read `Version/4.0` as an unsupported browser. Browser tabs
  strip those two markers while keeping the phone's own platform and Chrome
  version (`androidChromeUserAgent` in `web_page.dart`), and sign-in popups
  inherit the opener's user agent.
- **Links open in Relay** (2026-12-19, after the user's report: "when i
  click the link in browser or app. It will open phone default browser").
  A web link in chat or an app's tab opens a new Browser tab beside its
  opener, as on the desktop; a mail link still opens the phone's mail app.
  A localhost link opens the backend computer's page in a
  [local tab](../../../flutter/README.md#browser). A shared PDF has no
  inline viewer (see Known gaps).
- **Address switching on the phone** (the user's request, 2026-12-19). The
  experimental setting is in the phone's **Tabs** menu too and works as on
  the desktop. A tap on a page's web link that leaves the page goes to
  Relay (`LinkTabs.kt`): Android says only that a gesture led to a load, so
  the tapped element must be a link to the loading address, and a form's
  button, the page's script and redirects stay in the tab.
- **Downloads a page starts itself** (2026-12-29, after the user's report
  that ChatGPT said "Download started" and no file came). WebView does not
  name the frame that followed a `download` link, so Relay asks the tab's
  page (`page_downloads.js`), which also hands over a `blob:` file.
- **Browser history as on the desktop** (the user's choice, 2026-12-06,
  after finding the phone had none).
  Browser tabs add their pages to the history the server keeps for every
  device, and the search suggests pages from it. Highlights and a bug
  recording's page trace, which used the same switch, stay desktop only.

### Bug reports

- **Pages in reports' screenshots** (2026-12-17, after a report whose
  screenshot showed "Page not captured" over the whole page). Flutter's
  picture of the window leaves native web views out. Each shown page now
  draws the part on screen into the screenshot (`PageSnapshot.kt`), as on
  the Mac. Area capture, which uses the same pictures, stays off.
- **Touch notes** (2026-12-19, after the user's report
  that the coding app's tab stopped scrolling until it was reopened). Each
  page's web view notes every touch sequence it receives
  (`PageTouches.kt`), to tell a touch Relay broke off from a swipe the page
  got and did not scroll. The
  [development guide](../../development.md#bug-reports-and-requests) says how.
- **Screen and late drawing notes** (2026-12-29; the user found Relay laggy)
  say what a blink (`ScreenNotes.kt`) or a slow second (`LateDrawing.kt`)
  coincided with. **Show frame rate** is the user's choice.
- **Crash reports** (the user's request, 2026-12-23, after a heavy design
  page took the whole app down). The next start reports a crash by itself,
  from Android's own record (`ExitReasons.kt`), so its cause is read, not
  guessed. How to read one is in the
  [development guide](../../development.md#crash-reports-on-android).

## Off on Android

The desktop-only features: ad blocking, highlights, form
filling (the agent is told only the desktop app fills forms), region
screenshots, tab hover cards and self-updating (install each APK by hand).

## Known gaps

Most were found by reading the code; none is tested on a phone.

- **The whole app blinks white** (the user's report, 2026-12-29) from when an
  animated page opens until it closes, also on another tab. Cause unproven.
  First suspect: native layers with a page that always draws. By Chromium's
  source, a hidden tab's page is not told so and may draw on. Weaker:
  graphics memory that Flutter 3.50.0 frees only when Relay leaves the screen
  ([194406](https://github.com/flutter/flutter/issues/194406), fixed in
  3.50.4).
- **PDFs.** Android's WebView shows no PDF. The Mac has its own viewer and
  WebView2 has one built in, so Research PDF reports will not show.
- **File picker.** Unlike the Mac's, it opens for a page in a hidden tab
  too and does not name the site that asks. A page needs the user's tap to
  raise it, so this takes a tap followed at once by a tab switch.
- **Touch.** Tab dragging, the split view and menus were built for a mouse.

## What the user has tried

- A trial with pages as native layers (2026-12-02), on the latest Android
  (the user's word): "it is smoother". That build had no VPN tabs. On
  2026-12-29, of scrolling: "Pretty similar to chrome".
- VPN tabs: the [Browser VPN plan](../browser-vpn/master-plan.md#next)
  holds the user's report.

## Next

Check these on the phone with the next APK. Unless a line says more, only
widget or unit tests, `flutter analyze` and the build have checked it. Items
2, 11, 13, 16, 17 and 26 have no test.

1. With Tailscale on: the progress line while the agent works, chat sends
   and replies, and Room and Research open in tabs.
2. A page's file input opens the picker and the page receives the picked
   file, and several files where the page allows it.
3. VPN tabs and normal tabs both show and scroll smoothly with pages as
   native layers.
4. The bar with the right thumb: the pill opens the search, which rises
   above the on-screen keyboard with its best match next to the field; New
   tab keeps the search open and opens the pick in a new tab; Copy copies
   the address; hiding the keyboard with back closes the search; the tab
   list and Tools sheets take taps over a page shown as a native layer, and
   Tools' Back, Forward, VPN and Reload act on the page.
5. With Address switching on, the search lists open pages by last use
   before typing, the shown tab next to the field (tested with simulated
   pages only).
6. The back gesture closes the search, then chat, goes back in a page, then
   leaves Relay. Unverified: with the keyboard up, Android may use the
   first swipe to hide it.
7. Full screen keeps the status bar hidden after the app returns to the
   front and lets the page reach the top of the screen with no empty band.
8. Reload feedback: the pill's fill, the line, the faded picture over a
   reloading app (how long the picture delays the reload, and that it shows
   the app's own frame); a Browser reload ends its line for a normal page,
   a cached one and one with the network off, and the offline one says
   "Didn't reload".
9. A Browser tab left hidden and silent for 30 minutes, and the oldest tab
   past a **Tab limits…** count, unload and load again at their address
   when shown.
10. Pages opened on the phone come back as address suggestions on the phone
    and the Mac; whether the best suggestion fills in after the typed text
    with the phone's keyboard (the fill-in waits until the keyboard is
    composing no word).
11. Sign in to a site with Google's popup (the report used hk.jobsdb.com):
    the popup opens over the page, closes itself and leaves the site signed
    in; a VPN tab's popup too. Unverified: that Android's WebView reports
    Google's sized window as a dialog window, which the popup needs.
12. `https://centralfield.com/product-category/ssd/` loads in a Browser tab
    instead of the outdated-browser warning (unit tests and a `curl`
    reproduction only).
13. A report saved with an app tab and a Browser tab shown (one scrolled
    down) shows each page as it was on screen, and chat shows no **Capture
    an area** button.
14. The bar slides away while a Browser page scrolls down and back on a
    scroll up, with no stutter as the page resizes; it stays hidden at the
    end of a long page and comes back on a link to another page; how a page
    sized to the screen (`100vh`) behaves. The widget tests assumed logical
    pixels from Android's physical ones.
15. A web link in chat and in an app's tab (Room or Research) opens a
    Browser tab beside its opener, and a Browser page's own links stay in
    Relay.
16. Record a swipe, a tap and a two-finger pinch on an app tab, a swipe on
    a Browser tab and one on a tab opened during the recording; the report
    has one **Page touch** note each: moves and `dy` for swipes, `dx` and
    `dy` near 0 for the tap, 2 fingers for the pinch, the right tab titles
    and `unfinished` 0. When an app tab stops taking touches again, record
    it with the backend deployed: no `answerMs` means the page's script
    stalled; quick answers with a rising `hostPresses` mean presses missed
    the app's frame; quick answers alone, that the web view did not pass
    them on.
17. With **Address switching (experimental)** on: type an open tab's
    address, tap a page's link to it, and follow it from chat; each brings
    back that tab. A link to a new address opens a tab, and a search form,
    a `#` link, a picture link and a sign-in popup behave as the decision
    says, with the setting on and off.
18. The keyboard slides smoothly over a page and chat; whether a page's
    field near its foot stays visible.
19. A recording that switches tabs and opens a page saves readable page
    pictures in the report (`PageSnapshot.kt` `preview`), with no stutter as
    each is taken.
20. A tab switch slides the page: the one you leave moves left and fades,
    the new one comes in from the right, smoothly over pages shown as native
    layers and with no flash on a quick double tap of the previous-tab
    button.
21. In a Browser feed, a video shows its thumbnail or loaded first frame
    without the stretched play icon. Check that tapping still plays it,
    including after a reload. Chromium showed the paused first frame and
    the site's poster with a simulated WebView fallback.
22. The first start of a build with crash reports saves one for the crash of
    2026-12-23 about 22:10, if Android still holds it. Its cause decides the
    fix: a page's process that ended, which Relay does not handle and so
    closes, or Relay's own process out of memory.
23. Browse a few pages in a tab, close Relay from the recent apps and start
    it again: Back and Forward work as before, also after the tab unloads in
    a run (`BackForwardList.kt`). A tab that showed a login form, or a page
    that a form was sent to without a redirect, comes back with Back off,
    never on a blank page.
24. Over a Browser page, open Save report, raise the keyboard and scroll the
    dialog: no part of the page shows through it, nor as it closes, and the
    page is as it was afterwards.
25. On Android 10+, [download an attachment](../../../flutter/README.md#downloads)
    twice while signed in, then through VPN. Check names, contents, notices,
    redirects, ChatGPT's file card and closing the tab mid-transfer. Typing
    the address keeps the page and history unchanged. The agent opening it
    saves the file and gets the current view. Frames, apps and POSTs save
    nothing. No POST repeats as a GET.
26. After a white blink, save a report at once. If it goes on, install the
    [build without native
    layers](../../development.md#android-test-build), or one with Flutter
    3.50.4, and see whether it stops.

Then decide with the user which gaps to close first.
