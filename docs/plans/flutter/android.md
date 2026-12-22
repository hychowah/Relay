# Flutter Android test build

On 2026-11-30 the user asked to start Android work, after an investigation of
what it would take. Step 1 is a test APK of the existing client for a phone:
chat, tabs and app pages, with the phone layout below 900 px wide, where chat
is a sheet over the page (R01).

## Decisions

- **Build on WSL**, beside the running services, under memory and CPU caps
  and with a small Gradle heap ([development guide](../../development.md#android-test-build)).
  WSL already holds the Flutter SDK; the JDK and Android SDK went into the
  user's home, outside the repository.
- **One test APK**: a release build for 64-bit ARM, signed with this PC's
  debug key and installed by hand. A release key, an app store and an
  Android updater wait until a phone build is worth keeping.
- **Android code only where a page needs it.** The client already checks
  for macOS or Windows before each desktop feature, and every plugin it uses
  has an Android version, so the first build changed no Dart. Later
  features added Android-only files (the file picker, VPN tabs).
- **File inputs open the system picker** (2026-12-01, after the user found
  that attaching or uploading a file did nothing). A page's
  `<input type="file">` opens Android's file picker, which grants access to
  the picked files only, so Relay asks for no storage permission. Taking a
  photo from the input would need the camera permission and is left out.
- **No bar over the page while idle** (the user's choice on 2026-11-30, after
  the first phone run, where the "Open conversation" bar covered the bottom
  of the screen). With chat closed, narrow layouts show only a slim progress
  line with Stop while the agent works (R20); chat opens from the toolbar's
  chat button or that line.
- **Hidden tabs unload as on the desktop** (the user's choice, 2026-12-05):
  a Browser tab hidden and silent for 30 minutes, and the oldest tab past
  the **Tab limits…** count. There is no memory limit on Android: the
  WebView may run every page in one sandboxed process, so no page's memory
  can be read.

- **VPN tabs per tab, as on the desktop** (the user's choice on 2026-12-02,
  over one switch for the whole app). How they work, and what is unverified,
  is in the [Browser VPN plan](../browser-vpn/master-plan.md) (phase A).
- **One bar for the right thumb, optional full screen** (the user's choice
  on 2026-12-17, after a design sample; it replaced the toolbar and
  Browser bar at the bottom of 2026-12-05). One 60 px bar below the page
  (`PhoneBar`): the shown tab as a pill that opens the search, then Tabs,
  Chat and Tools. Between the pill and Tabs, once a second tab was shown,
  the previous tab's own icon with a swap mark shows it in one tap, and a
  second tap flips back (2026-12-19, as Ctrl+` on the desktop); its icon
  turns over like a coin and the pill slides in, with no motion where the
  phone asks for less. Holding the pill, or Tools' Reload, reloads the shown
  tab's page; an app tab gets a new page that reopens its view
  (2026-12-19). The pill fills while held, then shows a spinner and
  "Reloading" with a line along the bar's top; an app tab shows a faded
  picture of its old page until it is back, and an app tab's failed reload
  offers Try again (the user's choice of option B, 2026-12-19). A failed
  reload shows "Didn't reload" on the pill. A loaded Browser page whose
  reload fails keeps the web view's own error page, and its pill says so
  until the page's next load (the user's choice, 2026-12-19). Lists that
  open upward read from the bottom: the search's best match next to its
  field, the tab list by last use with the shown tab at the bottom. A New
  tab toggle beside the open search replaces Ctrl.
  Tools holds Record, Back, Forward, VPN and Reload at its foot, and the
  workspace menu above as tiles four to a row, without group labels, filled
  from the bottom row up, so every pick stays in the lower half of the
  screen; Appearance and Tabs open their settings in the tiles' place
  (2026-12-19). Not built: swipes on the bar, an unread dot on Chat, Close
  all. **Full screen** in Tools →
  Appearance, saved on the phone, hides the status bar only; the navigation bar
  stays. The window hides the bar itself (`StatusBar.kt`): Android ignores
  Flutter's `SystemChrome` modes in an app that targets SDK 36. The page then
  takes the bar's place, under the camera's cutout too.
- **The bar hides while reading** (the user's request on 2026-12-19, after
  Chrome and Edge). A scroll down of the shown page slides the bar out of
  view and the page takes its place; a scroll up, the page's top, another
  tab or chat alone brings it back, and the open search holds it. It slides after 90 px
  of scrolling one way instead of following the finger as Chrome's does,
  since resizing a native web view on every frame of a scroll would be
  jerky (`phone_bar_hiding.dart`). Only the page's own scrolling counts, as
  in Chrome: an app tab scrolls inside its frame, so there the bar stays.
- **Sign-in popups over the page** (2026-12-12, after the user's bug report
  that signing in to a site with Google stuck on a blank page). The WebView
  plugin loaded every window a page opens in the page's own tab, so Google's
  last page had no opener to hand the sign-in to. A sized window, as sign-in
  pages open, now shows over the app as a popup joined to its page, as on
  the Mac (`BrowserPopups.kt`): a bar names its site and has Close, and the
  page's `window.close()` or back closes it. It takes its tab's route, and
  the Browser's address rule closes it on a refused page; the page has
  begun loading by then, since stopping the load could cut the popup from its
  opener. Other new windows still load in the tab.
- **Links open in Relay** (2026-12-19, after the user's report: "when i
  click the link in browser or app. It will open phone default browser").
  A web link in chat or an app's tab opens a new Browser tab beside its
  opener, as on the desktop; a mail link still opens the phone's mail app.
  A local address gets no local tab on the phone, so it stays refused, and
  a shared PDF shows nothing (see Known gaps).
- **Address switching on the phone** (the user's request on 2026-12-19).
  The experimental setting is in the phone's **Tabs** menu too and works as
  on the desktop. A tap on a page's web link that leaves the page goes to
  Relay (`LinkTabs.kt`): Android says only that a gesture led to a load, so
  the tapped element must be a link to the loading address, and a form's
  button, the page's script and redirects stay in the tab.
- **Chrome user agent on Browser tabs** (2026-12-13, after the user's bug
  report that `centralfield.com` refused the page with an outdated-browser
  warning). Android's WebView adds `; wv` and `Version/4.0` to Chrome's user
  agent, and some sites read `Version/4.0` as an unsupported browser. Browser
  tabs strip those two markers while keeping the phone's own platform and
  Chrome version (`androidChromeUserAgent` in `web_page.dart`), and sign-in
  popups inherit the opener's user agent (`BrowserPopups.kt`).
- **Back goes back** (the user's choice on 2026-12-05, after the back
  gesture left the app from any page). Back first closes an open chat
  sheet, then goes back in the shown Browser page; with nothing to go back
  to, Android leaves the app as before.
- **Browser history as on the desktop** (the user's choice on 2026-12-06, after
  finding the phone had none). Browser tabs add their pages to the history the
  server keeps for every device, and the toolbar's search box suggests pages
  from it. Highlights and a bug recording's page trace, which used the same
  switch, stay desktop only.
- **Pages in reports' screenshots** (2026-12-17, after the user's bug report
  whose screenshot showed "Page not captured" over the whole page). Flutter's
  picture of the window leaves native web views out, and only the Mac drew
  pages into it. On Android each shown page now draws the part on screen into
  the screenshot (`PageSnapshot.kt`), as on the Mac. Area capture, which uses
  the same pictures, stays off.
- **Touch notes in bug recordings** (2026-12-19, after the user's report that
  the coding app's tab stopped scrolling until it was reopened). The
  recording showed each touch reaching the page but not whether its moves
  did. Each page's web view now notes every touch sequence it receives
  (`PageTouches.kt`), so a report tells a touch Relay broke off from a swipe
  the page got and did not scroll. In the next report (2026-12-19 08:50 UTC,
  "swipe to right didn't trigger side bar") the coding tab's web view got
  eight full swipes, but its app reported no press at all. Each note now
  says how fast the page's script answered after the touch, and how many
  presses an app tab's host page got outside the app's frame, to tell a
  stalled page from presses that missed the app.
- **Pages as native layers** (2026-12-02, after the user said the app
  "seems run quite laggy, it is like with low frame rate"). By default the
  web view drew each page into a texture that Flutter copied into its own
  frame, out of step with it; Flutter's documentation says fast scrolling
  of a web view is janky that way. The manifest turns on Hybrid
  Composition++ (`EnableHcpp`), which shows the web view as a native layer
  on Android 14 and later with Vulkan; other phones keep the old way. For
  such a phone, Hybrid Composition (`displayWithHybridComposition`) would
  be the next step, at some cost to Flutter's own drawing.

## Off on Android

The desktop-only features: ad blocking, downloads, highlights, form
filling (the agent is told only the desktop app fills forms), region
screenshots, tab hover cards and self-updating (install each APK by hand).

## Known gaps

Found by reading the code; none is tested on a phone.

- **PDFs.** Android's WebView shows no PDF. The Mac has its own viewer and
  WebView2 has one built in, so Research PDF reports will not show.
- **File picker.** Unlike the Mac's, it opens for a page in a hidden tab
  too and does not name the site that asks. A page needs the user's tap to
  raise it, so this takes a tap followed at once by a tab switch.
- **Touch.** Tab dragging, the split view and menus were built for a mouse.

## Evidence

On 2026-11-30, on WSL from `main` at `1548328` plus the Gradle settings, the
development guide's command built a 20.7 MB release APK in about two minutes
with Gradle's caches filled; the first build, downloading the NDK and SDK
parts, was killed at a 4 GB cap. The APK targets SDK 36 (minimum 24), carries
the Flutter engine for 64-bit ARM only, verifies as signed with the debug key
and has the `relay.appUrl` address built in. That address answered
`/api/config` with 200 from Windows through Tailscale. No Gradle or Kotlin
process remained after the build. Sent to the user's phone by Taildrop, it
installed and ran ("ran it"); the user reported only the bar above. The
progress line has widget tests; whether it was seen on the phone is not
recorded.

Of the second APK (no bar while idle), the user said "seems good"
(2026-12-01). Which checks of Next item 1 that covered is not recorded.

On 2026-12-01 a third APK, version 0.0.23 from `main` at `aecd783`, was
built at the user's word under a 3 GB cap (the services' slice had about
3.5 GB free) in about two and a half minutes. It carries the file picker
in its Dart and native code, the same debug key and the backend address,
and was sent to the phone by Taildrop. Whether it was installed is not
recorded.

On 2026-12-02 a fourth APK, still 0.0.23, with VPN tabs went to the phone
by Taildrop; the [Browser VPN plan](../browser-vpn/master-plan.md#next)
holds the user's report.

On 2026-12-02 a trial APK for smoother pages, still 0.0.23, was built from
`main` at `bd5e2b2` plus the manifest line, under the guide's 6 GB cap, in
135 seconds; it carries `EnableHcpp` and the same debug key. At the user's
word it went to the phone by Taildrop; on the latest Android (the user's
word) the user said "it is smoother". That build has no VPN tabs; the two
together are unchecked on a phone.

## Next

1. On the phone, with Tailscale on, check the progress line while the agent
   works, that chat sends and replies, and that Room and Research open in
   tabs.
2. On the phone, check that a page's file input opens the picker and the
   page receives the picked file, and several files where the page allows
   it. Only `flutter analyze` and the build have checked this; the APK of
   2026-12-01 has it and has not been reported run.
3. With the next APK, check that VPN tabs and normal tabs both show and
   scroll smoothly with pages as native layers.
4. With the next APK, check the one bar with the right thumb: the pill opens
   the search, which rises above the on-screen keyboard with its best match
   next to the field; New tab keeps the search open and opens the pick in a
   new tab; Copy copies the address; hiding the keyboard with back closes
   the search; the tab list and Tools sheets take taps over a page shown as
   a native layer, and Tools' Back, Forward, VPN and Reload act on the page.
   Check too that Full screen keeps the status bar hidden after the app
   returns to the front and lets the page reach the top of the screen with
   no empty band, and that the back gesture closes search, then chat, goes
   back in a page, then leaves the app. Reload feedback: the pill's fill, the line, the
   faded picture over a reloading app (how long the picture delays the
   reload, and that it shows the app's own frame), and that a Browser reload
   ends its line for a normal page, a cached one and one with the network
   off, and that the offline one says "Didn't reload". Only widget tests
   checked these.
5. With the next APK, check that a Browser tab left hidden and silent for
   30 minutes, and the oldest tab past a **Tab limits…** count, unload and
   load again at their address when shown. Only widget tests check the
   rules.
6. With the next APK, check that pages opened on the phone come back as
   address suggestions on the phone and the Mac, and whether the best
   suggestion fills in after the typed text with the phone's keyboard:
   the fill-in waits until the keyboard is composing no word. Only widget
   tests check this.
7. With the next APK, sign in to a site with Google's popup (the bug report
   used hk.jobsdb.com): the popup should open over the page, close itself
   and leave the site signed in. Check a VPN tab's popup too. Only
   `flutter analyze` and the build have checked this. Unverified: that
   Android's WebView reports Google's sized window as a dialog window, which
   the popup needs.
8. With the next APK, open `https://centralfield.com/product-category/ssd/`
   in a Browser tab and check that it loads instead of the outdated-browser
   warning. Only unit tests and `curl` reproduction have checked this.
9. With the next APK, save a report with an app tab and a Browser tab shown
   (one scrolled down) and check that the screenshot shows each page as it
   was on screen, and that chat shows no **Capture an area** button. Only
   `flutter analyze` and the build have checked this.
10. With the next APK, check that the bar slides away while a Browser page
    scrolls down and back on a scroll up, with no stutter as the page
    resizes; that it stays hidden at the end of a long page; that it comes
    back on a link to another page; and how a page sized to the screen
    (`100vh`) behaves. Only widget tests have checked this, with logical
    pixels assumed from Android's physical ones.
11. With the next APK, follow a web link in chat and in an app's tab (Room
    or Research) and check that it opens a Browser tab beside its opener,
    and that a Browser page's own links stay in Relay. Only unit tests have
    checked this.
12. With the next APK, record a swipe, a tap and a two-finger pinch on an
    app tab, a swipe on a Browser tab and one on a tab opened during the
    recording, and check one **Page touch** note each in the report: moves
    and `dy` for swipes, `dx` and `dy` near 0 for the tap, 2 fingers for
    the pinch, the right tab titles and `unfinished` 0. Only
    `flutter analyze` and the build have checked this. When an app tab
    stops taking touches again, record it with the backend deployed: no
    `answerMs` means the page's script stalled; quick answers with a rising
    `hostPresses` mean presses missed the app's frame; quick answers alone,
    that the web view did not pass them on.
13. With the next APK, turn on **Address switching (experimental)**, then
    type an open tab's address, tap a page's link to it, and follow it from
    chat: each should bring back that tab. Check that a link to a new address
    opens a tab, and that a search form, a `#` link, a picture link and a
    sign-in popup behave as the decision above says, with the setting on
    and off. Only `flutter analyze`
    and the build have checked this.
14. With the next APK, check that the keyboard slides smoothly over a page
    and chat, and whether a page's field near its foot stays visible.
15. Then decide with the user which gaps to close first.
