# Back inside connected apps
Status: active

## Outcome

On the phone, Android's back gesture goes one step back inside the connected
app on screen, and leaves Relay only when that app has nothing to go back to.
The user asked for it on 2026-12-28, for every connected app: "i need to the
phone version go back (like normal app behavior)".

The user's choices, all on 2026-12-28:

- The Back buttons in the phone's Tools and in the desktop bar work inside
  apps too: "both should work. more intuitive".
- After the agent shows a view, back follows the app's own order, as if the
  user had opened it. Research Web returns to the view before; Anki and
  Minutes go up one screen.
- Coding sessions gets nothing for now, so back leaves Relay from there as
  today.
- Back also works inside the Analysis and Backtest websites, and each
  website's own orchestrator handles its side: "let them handle it. it should
  be done anyway".
- Back closes an app's open panel or dialog first, before it changes the
  screen.

Each deploy, release and change to an app needs the user's word. Nothing was
tried on a phone.

Back closes the toolbar search, then the phone's chat, then goes back in the
page, then leaves Relay. An app that has not called `setBack` leaves Relay at
once.

Relay holds the generic part, once. What a step back is stays in each app.

## Contract

The [protocol](../../integration.md) describes it: `bridge.setBack`,
`relay.canGoBack` and `relay.goBack`, with no reply, in version 2. A step may
finish later, as Anki's does: the app then publishes its new context itself,
and a call that comes meanwhile may do nothing. Relay takes and saves contexts
in the order sent, so the later one stays.

### Cases

- **Versions.** An older app never says yes, so back works as today. A newer
  app skips the call on an older helper, and an older host page drops the
  unknown type. Backend, client and apps can be updated in any order.
- **Loading, reload, unload.** The answer belongs to the loaded page and
  starts at no. It is never kept from before a load: Anki, for one, reopens
  only its saved screen, with only the deck list under it. A late message from
  a page that a reload replaced changes nothing: each page has its own web
  view and answer, and a closed one ignores every message (`_disposed`). The
  token is no guard here, since it is the tab's id and a reload keeps it.
- **Tab switch.** Each tab's page has its own answer; back asks the shown one.
- **No answer.** Relay never waits, so there is no timeout. If an app hangs
  after a yes, back does nothing; Home, another tab and Reload still work. A
  quick second swipe that arrives at the app's first screen is ignored once.
  The same dead Back follows when an app, after a yes, loads a page without
  the helper. The protocol makes avoiding that the app's duty; no app loads
  such a page today.
- **Pending presentation.** A back swipe counts as the user taking over, as a
  tap does, and makes it stale. `relay.canGoBack` changes no generation, so it
  makes nothing stale.
- **Predictive back.** Android decides who handles back when the swipe starts,
  from what Relay said before. No manifest change: at an app's first screen
  Android 16 can preview leaving, and deeper in it should not.

### Why not another way

- **The web view's own history.** Android's WebView reports history changes
  for the main page only (Chromium review 2950043004), and an app runs in a
  frame inside Relay's host page. A trial in desktop Chromium agreed: the
  frame's history grew and the outer page got no event. Only Research Web
  keeps its screens in browser history, and history cannot refuse a step, as
  Anki must for unsaved text.
- **Asking the app at the gesture.** That is too late for Android, needs a
  timeout for older apps, and loses the preview of leaving.

### Not built

A reply, timeout or retry; Forward for apps; a preview of the app's previous
screen; the mouse's back button and a back key, which Relay does not handle
for any page today; support in the React fallback, which is maintained only
(R01) and ignores the message.

## Slices

1. **Relay: every page can go back.** Built 2026-12-28: `canGoBack` and
   `goBack()` on `PageSurface`.
2. **Relay: the contract.** Built 2026-12-28: `setBack` in
   `public/app-bridge.js`, both messages through `public/flutter-host.html` and
   `_HostedPage`, the back gesture and both Back buttons for any page, and the
   Room example, which goes back to the whole room.
3. **Minutes and Research Web, then the phone check.** They cover both kinds:
   screens in memory and screens in browser history. Needs a merge, a backend
   deploy, both apps' deploys and one APK, each on the user's word. Deploy the
   backend before trying the APK: it serves the helper and the host page, and
   an old host page drops the new message. The desktop button also needs a Mac
   and a Windows build, each on the user's word, and one check on each: Back
   in Minutes goes from a meeting to the library and then turns off.
   *Exit:* each app's own browser test, and the phone check below.
4. **Anki, Reader and Robot viewer,** in any order, with no new APK.
   *Exit, for each:* a browser test steps from its deepest screen to its first
   without a loop, and a short try on the phone.
5. **Analysis Web and Backtest Web.** Each website tells the adapter around
   it whether it can go back, and goes back when told; the adapter passes this
   on through `setBack`. The websites can be built before or beside slices 1
   to 4. *Exit:* a browser test in each website with a small parent page; one
   in the adapter's project with a framed page; then on the phone, back goes
   through three pages of each website and leaves at the first.

## Apps

The live app list on 2026-12-28. Each change is made in the app's own
repository, under its own rules.

- **Minutes:** open Download menu, meeting or upload, library, leave. The
  screens take about 4 lines in `web/src/relay.ts`, which already hears of
  each navigation; the menu's state is in `views/Reader.tsx`.
- **Research Web:** enlarged image or feedback preview, the previous view with
  its filters, then leave. The views take about 4 lines in `relay-v2.js` with
  the browser's `navigation` object, if the phone's WebView has it; otherwise
  the app counts its steps.
- **Anki** (checked by its worker): note, browse or animations, study, deck
  page, home, leave, at every width. An opened animation first goes back to
  the list. Study stays while an answer is unsent; the note screen stays while
  it saves and warns once about unsaved text. One function in `main.ts`,
  passed through `relay.ts`, which tells `setBack` before its "context
  unchanged" return and while presenting. It follows the `home-page` branch,
  whose home keeps the view `decks`.
- **Reader:** panel or selection, return from a jump, close the book, leave:
  the order its Escape key has.
- **Coding sessions:** no change for now. The user finds a swipe to the right
  more intuitive for showing the session list. If it is wanted later: the app
  has its own bridge, so both messages go into `src/view/bridge.js`.
- **Robot viewer:** on a narrow screen, close the open sidebar, then leave.
- **Analysis Web and Backtest Web:** one adapter serves both. They open on the
  original website in a second frame that the adapter cannot see into, so each
  website must take part. Both websites (projects `stock-research` and
  `ebitda-ev-spread`) already keep their pages in browser history. Proposed
  messages between adapter and website, with exact origins on both sides:
  - Adapter to website: `{type: "back.init"}` at every load of the frame. The
    website posts nothing before it.
  - Website to adapter: `{type: "canGoBack", canGoBack}` at once after that,
    then on every change.
  - Adapter to website: `{type: "goBack"}`.

  The website uses only the browser's `navigation.canGoBack`, its
  `currententrychange` event and `navigation.back()`; without them it never
  says yes. `history.back()` could move another frame. The Analysis website's
  orchestrator tried this on the live site in desktop Chromium and WebKit, in
  a frame from another origin: no on the first page, yes after a link and
  after a full reload, no again at the first page.

  In the adapter's `reader.js` the website's answer is no at each load of the
  frame, and is kept while the reader is shown over it. The same answer may
  come twice: a step back inside one document can also report a load, so a
  load does not mean a new page. A record goes back to the list, and a website
  opened from a record goes back to that record; at the first page of a tab
  opened by hand, back leaves. An adapter that is retired, because a website
  serves the protocol itself, needs none of this.

## Phone check

Needs an APK, on the user's word. Note the Android version.

1. Minutes: open a meeting and swipe back at once: the library shows. Swipe
   again: Relay closes. This shows whether the yes arrives before a fast
   swipe, which reading cannot tell. If it does not, stop before slice 4 and
   the adapter's part of slice 5.
2. Research Web: open three pages, change a filter and go back through each;
   the last swipe leaves. With an image enlarged, the first swipe closes it.
3. In a meeting with chat open, the first swipe closes chat and the second
   shows the library. The same with the search open, and once with the
   keyboard up.
4. A tab inside a meeting and another app at its first screen: switch between
   them; back follows the shown tab.
5. Reload a meeting's tab, then swipe back; note what happens.
6. Ask the agent to show a Research page and swipe back while it works: the
   app does not jump forward afterwards.
7. An app not changed yet leaves Relay as today, and a Browser tab goes back
   as before.
8. Tools' Back does the same as the swipe in an app, and is off at its first
   screen.
9. Swipe slowly at an app's first screen, then deeper in: Android's preview of
   leaving may show only at the first.
10. With slice 4, in Anki: swipe back with a dialog open. Android's WebView may
    close an open `<dialog>` by itself; exactly one thing may close.

## Next

- Slice 3, on the user's word: the backend deploy, the changes and deploys of
  Minutes and Research Web, then the APK for the phone check.
- The Analysis website: its orchestrator reports its part live on 2026-12-28,
  tried with a simulated parent page in desktop Chromium and WebKit. It wants
  to hear when the adapter's part is ready, to check both together.
- The Backtest website: its orchestrator reports its part approved by the user
  and merged on 2026-12-28 (`88e4fed` there), but not live: the nightly update
  installs it, and the stopped website must be started. Unchecked: whether
  other devices reach the adapter and the website under one scheme and
  hostname. If they do not, the site stays silent and back leaves Relay.
- Who builds and merges the change in `relay-stock-adapters`: the user's word,
  asked before the adapter's part of slice 5.
- When this plan closes, carry two facts to a standing document: why the app
  says its answer before the gesture, and that a second Back during a slow step
  may do nothing.
