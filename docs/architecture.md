# Architecture

Where code lives and where new code goes. Change it in the same commit that
adds, moves or removes an area.

## Areas

| Area | Paths | Owns | Uses |
|---|---|---|---|
| Service | `server/` | Records, routes, agent runs, app protocol, Browser and Files apps, the Browser's ad blocking rules, tab search by meaning, providers | `shared/` |
| Embedder | `embedder/` | The tab search's embedding engine in Python, a child process of `server/tab-search-engine.ts` that runs the model on the GPU | its pinned packages |
| Shared | `shared/` | Types and provider facts for the service and web page | only `shared/` |
| Web page | `web/` | The React browser fallback | `shared/` |
| App bridge | `public/` | `app-bridge.js`, which apps load, and the Flutter host page | nothing |
| Flutter client | `flutter/lib/` | The main client: tabs, chat, page surfaces, settings | its own files |
| Page scripts | `flutter/assets/` | JavaScript run inside web pages (`page_*.js`), the update script | nothing |
| Mac runner | `flutter/macos/Runner/` | macOS-only Swift: PDF viewer, new tabs and popup windows a page opens, downloads, ad blocking, site icon fetches, the window | Flutter |
| Windows runner | `flutter/windows/runner/` | Flutter's template runner, and `screen_fill.cpp`: the window covers the screen for a fullscreen page or for F11 | Flutter |
| Android runner | `flutter/android/app/src/` | Flutter's template host; `MainActivity.kt`, which answers the channel and holds the file picker for pages' file inputs; `VpnTabs.kt`, VPN tabs' web view settings; `StatusBar.kt`, Full screen's hidden status bar ([Android test build](plans/flutter/android.md)) | Flutter |
| Room example | `examples/` | A sample app that joins by the protocol | nothing from Relay |
| Tools | `tools/` | Developer tools, and `flutter-experiment.ts` (below) | `server/`, `shared/` |
| Tests | `tests/`, `flutter/test/`, `flutter/integration_test/`, `flutter/test_driver/` | Node, Flutter and Mac tests | what they test |

The service has two entry points: `server/index.ts` serves the web page, and
`tools/flutter-experiment.ts` serves the Flutter client.

## Where new code goes

- A service feature: `server/<feature>.ts` exporting `add<Feature>(app,
  store)`, added in `runtime.ts`, like `devices.ts`. `store.ts` is at its
  limit: a feature that needs new tables first splits it as Known debt says,
  in a commit of its own.
- A change to the app protocol: `shared/types.ts`, `server/integrations/http.ts`,
  `public/app-bridge.js`, the Room example and [the protocol](integration.md)
  together. Relay holds no code for one particular app.
- A Flutter feature: its own `flutter/lib/<feature>.dart`, opened from
  `main.dart` with one call. Its state gets its own class there (like
  `tab_memory.dart`), not fields in `workspace.dart`. Service calls go in
  `relay_api.dart`.
- A script run inside web pages: `flutter/assets/page_<feature>.js`, checked
  in Chromium by `tests/page-<feature>.test.ts`.
- Desktop-only code (the Android build leaves it off): a whole feature in its
  own file whose first line says `Desktop only` (or `Desktop only (macOS)`),
  started behind a `Platform` check; a desktop-only member of a shared file
  gets a `/// Desktop only.` line.
- macOS-only native code: one Swift file per feature in
  `flutter/macos/Runner/`, reached through the `app.relay/browser` channel.
  The window reports presses on a page on `app.relay/page-press`, which
  `page_press.dart` hears from startup, before any page exists, and
  downloads on `app.relay/downloads`, which `browser_downloads.dart` hears,
  and blocked loads on `app.relay/ad-block`, which `browser_ad_block.dart`
  hears.
  That file, not the runner, picks where each download goes.
- Android-only code: a whole feature in its own file whose first line says
  `Android only`, started behind a `Platform` check, like
  `android_file_chooser.dart`. Native code: one Kotlin file per feature
  beside `MainActivity.kt`, which answers the `app.relay/browser` channel
  as the Mac window does.
- Windows-only code: `flutter/lib/windows_web_view.dart`, behind the
  `webview_flutter` interface. Native window code: one C++ file per feature
  in `flutter/windows/runner/`, answering on the `app.relay/browser` channel
  as the Mac window does.
- `web/` is the browser fallback, maintained only (R01 in the
  [master plan](plans/prototype/master-plan.md)): keep its chat and app
  opening working and fix bugs in place; it is not split.
- Tests: `tests/<feature>.test.ts` and `flutter/test/<feature>_test.dart`.
  Shared Flutter fakes go in `flutter/test/support/`, Mac-run helpers beside
  `flutter/integration_test/fixture.dart`. Production code never imports them.

## Boundaries

- `web/` and `server/` meet only through `shared/`. Checked by the rule
  "web and server meet only in shared".
- `shared/` imports only `shared/`. Checked by "shared imports only shared".
- Only `flutter/lib/windows_web_view.dart` imports `webview_all_windows`.
  Checked by "Windows web view stays in its adapter", which allows that file.
- Not checked by a rule: the text the tab search shares reaches only
  `server/tab-search.ts` and the engine it starts (`embedder/`), never the
  network, logs, disk or the agent, and only for pages `TabSearch` shares:
  never from a VPN tab or a page with a password field
  (`flutter/assets/page_password.js`; a field in another site's frame or a
  closed shadow root, or added after the read, is not seen). The engine gets
  no credentials and loads only pinned weights, without remote code.
- Not checked by a rule: tab pictures (`flutter/lib/tab_pictures.dart`)
  stay in the app's support folder on this device (macOS and Windows), never
  in the saved session or on the server. None is kept of a VPN tab or a page
  with a password field, and a tab's picture is deleted when the tab closes.
  Tab icons (`flutter/lib/tab_icons.dart`) likewise stay in the app's support
  folder on each device, and go when their tab closes, but unlike pictures an
  icon is kept for a VPN tab and for a page with a password field.
- Only `server/filter-lists.ts` reads filter-list text; nothing from a list
  runs in a page, and ad blocking is attached only to Browser tabs. Not
  checked by a rule.
- Not checked by a rule: a device reaches the service over the user's private
  tailnet, through a forward to the service's loopback port ([Open it from
  another device](running.md#open-it-from-another-device)).
- Not checked by a rule: only a local Browser tab (`BrowserRoute.local`),
  which the user opens, reaches the localhost of the computer that runs the
  backend: on the Mac through the backend's proxy with the `local` login,
  which reaches nothing else, and on Windows directly. A public page's link
  never gets a local tab, and the agent's presentations never open or move one.
- Not checked by a rule: the Flutter client talks to the service only over
  HTTP and WebSocket, and apps join only by the protocol. On the Mac every
  fetch Relay makes for a Browser tab (its PDF, its site icon) uses the tab's
  route, `WKWebView.tabFetches`, so a VPN tab's fetches never leave its tunnel.
  A download runs in its tab's own data store, so it should keep the tab's
  route (unverified for VPN tabs). On Windows a VPN tab runs in a WebView2
  browser of its own that sends every load to the proxy
  (`windowsProxiedPage`), so its downloads and PDFs should too (unverified),
  and its site icon is fetched through the same proxy. On Android, once a
  VPN tab has opened, every web view's loads pass through the app's tab
  proxy (`android_vpn.dart`), which sends a load to the backend's proxy only
  when its page answers the proxy login as a VPN tab.

## Known debt

| File | Lines | Where its code should go |
|---|---|---|
| `flutter/lib/web_page.dart`, `flutter/test/web_page_test.dart` | 1,425, 840 | `mac_browser.dart` (macOS), `page_highlights.dart`, `hosted_page.dart`; the test's fake to `flutter/test/support/` |
| `flutter/lib/workspace.dart` | 1,220 | `conversation_state.dart`; saving and restoring tabs lives in `workspace_session.dart`, a `part` of it |
| `server/store.ts` | 877 | Keeps the database and schema; `store-browser.ts`, `store-runs.ts`, `store-memory.ts` |
| `server/app.ts` | 864 | `tool-handlers.ts`, `runs.ts`; bots and memories to `add*` route modules |
| `web/App.tsx`, `web/style.css` | 1,875, 2,305 | Maintained fallback, not split |

## The Flutter shell

`flutter/lib/main.dart` holds startup, `RelayApp` and `RelayShell`: the state
owners and listeners, fullscreen, the banner and the toolbar. Each region of
the window has its own module:

| Module | Region |
|---|---|
| `address_bar.dart` | `BrowserBar`, its address field, and `AddressInput`: fill-in, the list's rows and keys, Go |
| `address_list.dart` | `AddressList`: the address bar's list of open tabs and visited pages, with what Enter does above them |
| `new_tab_page.dart` | `NewTabPage`: app search, other devices' tabs |
| `page_stack.dart` | `PageStack`: every tab's page, split panes with their title rows and buttons, dividers, drop zones |
| `chat_dock.dart` | `ChatDock` and `ChatLayout`: dock, phone sheet, width |
| `chat_panel.dart` | `ChatPanel` and `ChatInput`: header, transcript, composer |
| `area_capture.dart` | `AreaCapture`: area picking and its attachment |
| `tab_search.dart` | `TabSearch`: the search of open tabs, matching by words and by meaning, open in the toolbar, a split pane or an address bar |
| `tab_search_box.dart` | `TabSearchField` and `TabSearchBox`: the tab search's field, with the toolbar's tab strip beside it, and its list, from the toolbar or a split pane; the tab row and keyboard hand-over the address bar's list shares |
| `tab_picks.dart` | `TabPicks`: the tab search's memory, kept on this device only, of the website or app picked for each typed text |
| `tab_keys.dart` | `TabKeys` (desktop only): the number keys that give a tab a number and show that tab |
| `workspace_menu.dart` | `WorkspaceMenu`, `ShellActions` and `WorkspaceAction`: menu, dialogs, bug reports |
| `top_bar_hiding.dart` | `TopBarHiding` and `TopBar` (desktop only): Hide top bar, the toolbar and address bars sliding out of view |
| `android_full_screen.dart` | `FullScreen` (Android only): Full screen, the status bar hidden |
| `back_swipe.dart` | `BackSwipe`: the system back (sent only on Android, so no `Platform` check) closes a phone's chat, then goes back in the page |

On Android the shell puts the toolbar below the page and `PageStack` puts a
Browser tab's bar below its page (`barsAtBottom`).

State that must outlive a region's widget, or that several regions read, is an
owner object the shell creates, disposes and hands down; the region's widget
is a stateless view of it. The shell pushes the selected tab into each owner
with `follow`. An owner keeps its state private and offers getters and
methods named for what the user does; a view uses only those and never passes
its own `BuildContext` to it. An owner the shell redraws on is a
`ChangeNotifier`; never call a method that notifies during a build (`follow`
runs in the build and never notifies).

A new region or feature follows the same pattern in its own module. The shell
never recreates a tab's native page view: `PageStack` keeps every page in one
keyed slot, so nothing above it may change the widgets' parent chain.
