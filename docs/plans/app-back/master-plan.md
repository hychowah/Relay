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

This is a plan. The user has approved no build, deploy, release or change to
an app. It was made by reading the code; nothing was tried on a phone.

The order of today stays: back closes the toolbar search, then the phone's
chat, then goes back in the page, then leaves Relay. It fails for apps today
because `BackSwipe` (`flutter/lib/back_swipe.dart`) asks only a Browser page
whether it can go back, so on an app's tab Android leaves Relay.

Relay holds the generic part, once. What a step back is stays in each app.

## Contract

Protocol version 2 stays. Both messages use its usual `version` and `token`
and its window and origin checks. Neither carries a context, a generation or
an id, and there is no reply.

- `relay.canGoBack`, app to Relay, with `canGoBack` (boolean): sent when the
  answer changes. After each `relay.ready` the answer is no until the app
  says otherwise.
- `relay.goBack`, Relay to app, with no fields: sent when the user goes back
  while the last answer was yes.

An app that uses the helper (`public/app-bridge.js`) calls
`bridge.setBack?.(goBackOneScreen)`, or `bridge.setBack?.(null)` at its first
screen. The comment on `setBack` is part of the work:

> Says how to go one step back from what is shown now, or null when there is
> nothing to go back to, so that Relay's Back leaves the app. Call it whenever
> that changes, also from `present`: it does not touch the context. The
> function may stay on the same screen, as to ask about unsaved text. An open
> panel or dialog is a step: close it first, and never act on the screen under
> it. Every step must lead towards null, or Back can never leave.

The helper keeps the latest function and sends `relay.canGoBack` only when yes
or no changes. On `relay.goBack` it runs the function, then does what a press
does: ends a pending presentation, removes the explanation and sends the
current context. A step may finish later, as Anki's does: the app then
publishes its new context itself, as it does now, and a call that comes
meanwhile may do nothing. Relay takes and saves contexts in the order sent, so
the later one stays. Without a function the helper ignores the message.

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

1. **Relay: every page can go back.** `PageSurface`
   (`flutter/lib/pages/page_surface.dart`) gets `canGoBack`, moved up from
   `BrowserSurface`, and one `goBack()`. `browserAction` stays on
   `BrowserSurface` with its Browser-only actions, and a Browser page's
   `goBack()` is its `browserAction('back')`. `Workspace.browserAction`, which
   records the action and counts it as the user's, sends `back` to
   `page.goBack()` and every other action to `page.browser`. No change in
   behavior: the four reads of `canGoBack` (the two Back buttons,
   `back_swipe.dart` and `toolbar_search.dart`) now ask the page, still only
   for a Browser page. Slice 2 opens the first three to apps;
   `toolbar_search.dart` asks whether a Browser tab is still blank and stays
   so. `workspace.dart` is at its size limit and grows by a line or two: the
   worker reports the count and what its look found, and the orchestrator
   decides the raise.
   *Exit:* `tools/test-flutter` prints "All tests passed!"; `flutter analyze`
   and the structure check pass.
2. **Relay: the contract.** `setBack` and `relay.goBack` in
   `public/app-bridge.js`; the new type in the pass-on list of
   `public/flutter-host.html`; the answer, its reset on `relay.ready` and the
   sending in `_HostedPage` (`web_page.dart`, about 15 lines, within its
   limit); `BackSwipe` and the Back buttons in `desktop_bar.dart` and
   `phone_tools_sheet.dart` ask any page; the Room example goes back to the
   whole room. Standing documents: `docs/integration.md`, the
   `back_swipe.dart` row of `docs/architecture.md`, `flutter/README.md`, and
   "Back goes back" with Next item 6 in
   [the Android plan](../flutter/android.md).
   *Exit:* `tests/app-bridge.test.ts` shows sending only on a change, no
   effect on a pending presentation, and `relay.goBack` ending one;
   `tests/flutter-host.test.ts` passes both messages through the real host
   page with Room in it, from a zone back to the whole room, where the answer
   is no; `web_page_test.dart` shows the reset on ready and that the answer is
   no manual change; `android_layout_test.dart` shows search, chat, app,
   leave, and the right answer after a tab switch and a reload; there and in
   `desktop_bar_test.dart`, each Back button is on for an app that can go back
   and off for one that cannot.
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
  frame, and is kept while the reader is shown over it. A record goes back to
  the list, and a website opened from a record goes back to that record; at
  the first page of a tab opened by hand, back leaves. An adapter that is
  retired, because a website serves the protocol itself, needs none of this.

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

- The user's approval of slice 1.
- The Analysis website: its orchestrator reports that the user approved its
  part there on 2026-12-28, closing its dialog and phone menu first included,
  and that a worker is building it. Open until it is live on the website.
- The Backtest website: its orchestrator reports that the messages fit, after
  a trial in desktop Chromium, and asks the user before it builds. The website
  must also accept the adapter at its forwarded port, which other devices use.
- Who builds and merges the change in `relay-stock-adapters`: the user's word,
  asked before the adapter's part of slice 5.
