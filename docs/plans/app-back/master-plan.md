# Back inside connected apps
Status: active

## Outcome

On the phone, Android's back gesture goes one step back inside the connected
app on screen, and leaves Relay only when that app has nothing to go back to.
The user asked for it on 2026-12-28, for every connected app: "i need to the
phone version go back (like normal app behavior)".

This is a plan. The user has approved no design, build, deploy, release or
change to an app. It was made by reading the code; nothing was tried on a
phone.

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
> function may stay on the same screen, as to ask about unsaved text. Every
> step must lead towards null, or Back can never leave.

The helper keeps the latest function and sends `relay.canGoBack` only when yes
or no changes. On `relay.goBack` it runs the function, then does what a press
does: ends a pending presentation, removes the explanation and sends the
current context. An app whose step finishes later, as Anki's does, publishes
its new context itself, as it does now. Without a function the helper ignores
the message.

### Cases

- **Versions.** An older app never says yes, so back works as today. A newer
  app skips the call on an older helper, and an older host page drops the
  unknown type. Backend, client and apps can be updated in any order.
- **Loading, reload, unload.** The answer belongs to the loaded page and
  starts at no. It is never kept from before a load: Anki, for one, reopens
  only its saved screen, with only the deck list under it.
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

1. **Relay: every page can say whether it can go back.** `canGoBack` and
   `browserAction` move from `BrowserSurface` to `PageSurface`
   (`flutter/lib/pages/page_surface.dart`), and `browserAction` becomes
   `pageAction`, in `Workspace` too. The desktop bar, the phone's Tools sheet
   and `toolbar_search.dart` read them through `page.browser`; they stay
   Browser-only until question 1 is answered. No change in behavior.
   `workspace.dart` is exactly at its size limit and must not grow.
   *Exit:* `tools/test-flutter` prints "All tests passed!"; `flutter analyze`
   and the structure check pass.
2. **Relay: the contract.** `setBack` and `relay.goBack` in
   `public/app-bridge.js`; the new type in the pass-on list of
   `public/flutter-host.html`; the answer, its reset on `relay.ready` and the
   sending in `_HostedPage` (`web_page.dart`, about 15 lines, within its
   limit); `BackSwipe` asks any page; the Room example goes back to the whole
   room. Standing documents: `docs/integration.md`, the `back_swipe.dart` row
   of `docs/architecture.md`, `flutter/README.md`, and "Back goes back" with
   Next item 6 in [the Android plan](../flutter/android.md).
   *Exit:* `tests/app-bridge.test.ts` shows sending only on a change, no
   effect on a pending presentation, and `relay.goBack` ending one;
   `tests/flutter-host.test.ts` passes both messages through the real host
   page with Room in it, from a zone back to the whole room, where the answer
   is no; `web_page_test.dart` shows the reset on ready and that the answer is
   no manual change; `android_layout_test.dart` shows search, chat, app,
   leave, and the right answer after a tab switch and a reload.
3. **Minutes and Research Web, then the phone check.** They cover both kinds:
   screens in memory and screens in browser history. Needs a merge, a backend
   deploy, both apps' deploys and one APK, each on the user's word.
   *Exit:* each app's own browser test, and the phone check below.
4. **Anki, Reader, Coding sessions and Robot viewer,** in any order, with no
   new APK. *Exit, for each:* a browser test steps from its deepest screen to
   its first without a loop, and a short try on the phone.
5. **Analysis Web and Backtest Web,** only if the user wants them (question 4).

## Apps

The live app list on 2026-12-28. Each change is made in the app's own
repository, under its own rules.

- **Minutes:** meeting or upload, library, leave. About 4 lines in
  `web/src/relay.ts`, which already hears of each navigation.
- **Research Web:** the previous view with its filters, then leave. About 4
  lines in `relay-v2.js` with the browser's `navigation` object, if the
  phone's WebView has it; otherwise the app counts its steps.
- **Anki:** note, browse or animations, study, deck page, decks, leave. One
  function in `main.ts`, passed through `relay.ts`. It waits for the shape of
  the home page being built, which may become the first screen.
- **Reader:** panel or selection, return from a jump, close the book, leave:
  the order its Escape key has.
- **Coding sessions:** it has its own bridge, so both messages go into
  `src/view/bridge.js`. What a step is: question 3.
- **Robot viewer:** on a narrow screen, close the open sidebar, then leave.
- **Analysis Web and Backtest Web:** one adapter serves both. They open on the
  original website in a second frame that the adapter cannot see into, so the
  adapter's change alone does little in daily use; each website must take
  part. Backtest's website source is still to be found.

## Phone check

Needs an APK, on the user's word. Note the Android version.

1. Minutes: open a meeting and swipe back at once: the library shows. Swipe
   again: Relay closes. This shows whether the yes arrives before a fast
   swipe, which reading cannot tell. If it does not, stop before slice 4.
2. Research Web: open three pages, change a filter and go back through each;
   the last swipe leaves.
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
8. Swipe slowly at an app's first screen, then deeper in: Android's preview of
   leaving may show only at the first.

## Next

The user's choices, asked one at a time, each with this plan's suggestion:

1. Should the Back button in the phone's Tools and in the desktop bar also
   work for apps? Suggested: yes for both. Needed before slice 2, so that one
   APK covers the phone. The desktop bar then also needs a Mac and a Windows
   build, each on the user's word, and one check of Back on each.
2. After the agent shows a view, where does back go? Suggested: each app
   follows its own order, so Research Web returns to the view before, and Anki
   and Minutes go up one screen.
3. In Coding sessions, is one step back from a session the session list or the
   session before it? Suggested: the list, then leave.
4. Should back also work inside the Analysis and Backtest websites, which
   means changing those websites too?
5. Should back close an app's open panel or dialog first? Suggested: yes, as
   other Android apps do.

Then the user's approval of slice 1. The relay-anki worker's comments on the
contract are asked for.
