# Architecture

Where code lives and where new code goes. Change it in the same commit that
adds, moves or removes an area.

## Areas

| Area | Paths | Owns | Uses |
|---|---|---|---|
| Service | `server/`, except `server/memory/` and `server/evaluation/` | Records, routes, agent runs (`runs.ts`: each run from the question to its end, Stop and shutdown; `run-steps.ts`: its model steps, what the provider answered and which text each wrote), paid requests within a limit for the memory evaluation and `tools/app-trial.ts` (`provider-budget.ts`), the releases of Relay that ran, with their source (`releases.ts`, `/api/releases/:id/files`), the clearing of deleted text from the database file (`erased-text.ts`), app protocol, Browser and Files apps, the Browser's ad blocking rules and web search, tab search by meaning, connections to the model providers and Parallel (`provider-connection.ts`, `key-gate.ts`), the NordVPN check of web search and the Browser (`nordvpn.ts`), the VPN sites list (`vpn-sites.ts`) | `shared/`, the `index.ts` of Memory and of Evaluation |
| Memory | `server/memory/` | How Relay remembers: memories and their earlier and planned values, the numbered changes to them from which any past state is rebuilt (`history.ts`, `state.ts`), the record of what each step was given (`reads.ts`), pending rewrites and their approval (`rewrites.ts`), projects with their pages and suggestions, which project a question starts in, the agent's memory and project tools, what each step is given, the check after a reply, `/api/memories` and `/api/projects`. The decisions that a trial may make in another way are its stages, one file each in `stages/`: `routing.ts`, `extraction.ts`, `schedule.ts`, `updates.ts`, `search.ts`, `ranking.ts` and `context.ts`. `index.ts` is its interface, in two parts: `MemoryManager`, which any memory tried in its place must have, and `Memory`, which Relay needs besides; `host.ts` is what it asks of its host, which is `Store` | `shared/`, `server/word-search.ts` |
| Evaluation | `server/evaluation/` | What was wrong with Relay's answers: the reports by the user or the agent (`flags.ts`) and the private test cases made of them (`cases.ts`, `inputs.ts`), for which the data folder must be private (`private-folder.ts`), with the checks that Relay proposes (`draft.ts`) and a person reviews (`view.ts`, `review.ts`), what a case may still use of the chats and of memory (`usable.ts`), and what a forget takes out of them (`forgotten.ts`), found by a match that takes too much on purpose (`broad-match.ts`), and how a value or an answer is scored against a check, and what it took to find (`score.ts`), by what counts as right (`rubric.ts`). It also keeps the comparisons of versions of memory on those cases (`comparisons.ts`): it hands out what a side may be given of a case, and keeps, scores and scores again what the side found. What one way of trying a case again does in its own way is behind `Trial` (`trial.ts`): what it hands out or what the case lacks for it, how it reads a result, and what it tells the scorer. `retrieval.ts` looks up again what an answer looked up, and `manager.ts` says the user's messages again, for which `recording.ts` tells what the model did then. What both use of a case, and what goes to a side and back, is in `replay.ts`, and `sides.ts` says which versions can be compared. A real model is asked only while the user allows it (`permission.ts`), and gets only what `outgoing.ts` lets leave, which also says it to the user. Apart from the database it owns private studies of a connected app's evidence, each in a folder of its own (`study.ts`): how the folder is laid out and `study.json` checked, what a person confirmed, the freeze and its corrections, the evidence, and the runs with their planned answers or ordinary chats and a person's grades, which are written once. `study-grading.ts` holds what whoever judges an answer may see, which grade counts, and the grades of an AI outside Relay: the file for it, what it said, and the list of what a person checks of that. `study-prompt.ts` holds how a question is asked, what the user is told of what is sent and how an answer loses its sources for the blind verdict; `study-permission.ts` the permission of both kinds of run and the only way to a model, for one request or for the many of a chat; `study-result.ts` counts what the grades say, and what Relay's record says that a chat consulted. `index.ts` is its interface; `host.ts` is what it asks of its host, which is `Store` | `shared/`, `server/word-search.ts`, Memory's `index.ts` |
| Embedder | `embedder/` | The tab search's embedding engine in Python, a child process of `server/tab-search-engine.ts` that runs the model on the GPU | its pinned packages |
| Shared | `shared/` | Types and provider facts for the service and web page | only `shared/` |
| Web page | `web/` | The React browser fallback | `shared/` |
| App bridge | `public/` | `app-bridge.js`, which apps load, and the Flutter host page | nothing |
| Flutter client | `flutter/lib/`, except `flutter/lib/pages/` and `flutter/lib/evaluation/` | The main client: tabs, chat, settings | its own files, the `pages.dart` of the Web page engine, the `test_cases.dart` of the Test case screens |
| Test case screens | `flutter/lib/evaluation/` | Workspace menu → Test cases, on a computer only: the list, the review of a private test case, and the comparisons of versions of memory with their judging. `test_cases.dart` is its interface | the client's `relay_api.dart` and `workspace_style.dart` |
| Web page engine | `flutter/lib/pages/` | A tab's web page on each platform: how it is made, loaded, routed (VPN tabs too) and read, with its ad blocking, downloads, pictures, site icon and back-forward list. `pages.dart` is its interface | the client's `relay_api.dart`, `relay_records.dart`, `relay_keys.dart`, `workspace_style.dart` and `tab_files.dart` |
| Page scripts | `flutter/assets/` | JavaScript run inside web pages (`page_*.js`), the update script | nothing |
| Mac runner | `flutter/macos/Runner/` | macOS-only Swift: PDF viewer, new tabs and popup windows a page opens, downloads, ad blocking, a tab's cookieless fetches (site icons, copied images), a tab's kept back-forward list, the window | Flutter |
| Windows runner | `flutter/windows/runner/` | Flutter's template runner, and `screen_fill.cpp`: the window covers the screen for a fullscreen page or for F11 | Flutter |
| Android runner | `flutter/android/app/src/` | Flutter's template host; `MainActivity.kt`, which answers the channel and holds the file picker for pages' file inputs; `VpnTabs.kt`, VPN and local tabs' web view settings; `BrowserPopups.kt`, sign-in popups a page opens; `BrowserDownloads.kt`, Browser downloads and their publication to Downloads; `PageScripts.kt`, how a page script is added at the start of every document; `VideoPreviews.kt`, Browser video posters and first frames; `StatusBar.kt`, Full screen's hidden status bar; `PageSnapshot.kt`, page images for reports and the agent; `BackForwardList.kt`, a tab's kept back-forward list; `PageTouches.kt`, the touches pages' web views receive, for bug reports; `ScreenNotes.kt`, the app, Flutter's surface and the pages going on and off the screen, and the phone's kind of connection changing, for bug reports; `LateDrawing.kt`, what the window draws and how busy the phone is, for bug reports; `ExitReasons.kt`, Android's record of how Relay last closed, for crash reports; `LinkTabs.kt`, link taps that address switching takes ([Android test build](plans/flutter/android.md)) | Flutter |
| Room example | `examples/` | A sample app that joins by the protocol | nothing from Relay |
| Tools | `tools/`, `.github/workflows/` | Developer tools. `opencode.yml` checks upgrades and opens draft PRs, with the dependency changes in `opencode-upgrade.ts`; `test-flutter` runs the Flutter tests under the machine's shared test limits; `memory-eval.ts` compares versions and models on made-up conversations, its parts in `tools/memory-eval/` and its conversations in `tests/fixtures/memory-eval/`. With `--private` it compares versions of memory on the user's own test cases, through the routes of a running Relay (`private.ts`), each version cut off in a process of its own (`sides.ts`; inside it `replay.ts`, with `again.ts` and `schedule.ts` to say messages again at their pace and `agent.ts` for a real model, on a stand-in for Relay in `replay-host.ts`), and written by `private-report.ts`. With `--study` it takes a private study through its steps (`study.ts`): `study-page.ts` serves the pages for review, freezing, paid run permission and grading on loopback, accessible directly or in a Relay local tab, `app-source.ts` gets the evidence from the app, `answers.ts` plans and asks for the answers, each from a model with nothing but a prompt (`bare-model.ts`), `chats.ts` plans the chat checks and holds each with Relay's own agent in a throwaway Relay that has the app, `delivered.ts` tells what of the evidence stood in a request, and `study-report.ts` writes the report. `page.ts` is what its pages look like. `app-trial.ts` asks one question of an empty Relay that has one app, and records the answer and its cost, for the trial in the [assistant plan](plans/assistant/master-plan.md) | `server/`, `shared/`, `tests/fixtures/` |
| Tests | `tests/`, `flutter/test/`, `flutter/integration_test/`, `flutter/test_driver/` | Node, Flutter and Mac tests | what they test |

The service has one entry point, `server/index.ts`. It serves the Flutter
client and the web page from the same records.

## Where new code goes

- A service feature: `server/<feature>.ts` exporting `add<Feature>(app,
  store)`, added in `runtime.ts`, like `devices.ts`. `store.ts` is at its
  limit: a feature that needs new tables first looks at it as
  [Large files](#large-files) says and, if the look finds a cost, splits it
  in a commit of its own.
- A memory feature: inside `server/memory/`. Its interface, `index.ts`, and
  `MemoryHost` grow only when the other side needs something new. How it
  decides, such as which value stands or what fits, goes into a stage, whose
  contract in `stages/contracts.ts` gets a new number when its shape changes.
  An answer uses only what `ManagerModule` names, which is all that another
  memory must provide to be tried in a replay; `tests/fixtures/invented-memory.ts` is one
  that has nothing else.
- What judges answers: inside `server/evaluation/`, never in memory, which it
  judges. Its interface and `EvaluationHost` grow as memory's do.
- A change to the app protocol, with [the protocol](integration.md), and the
  Room example when it shows the feature. What passes through the server:
  `shared/types.ts` and `server/integrations/http.ts`. A message between an
  app's frame and the client: `public/app-bridge.js`, the list in
  `public/flutter-host.html`, which drops any type not in it, and `_HostedPage`
  in `flutter/lib/pages/web_page.dart`. Relay holds no code for one particular
  app.
- A Flutter feature: its own `flutter/lib/<feature>.dart`, opened from
  `main.dart` with one call. Its state gets its own class there (like
  `tab_memory.dart`), not fields in `workspace.dart`. Service calls go in
  `relay_api.dart`.
- What shows or judges private test cases and comparisons: inside
  `flutter/lib/evaluation/`. The rest of the client opens it by
  `test_cases.dart`, its interface.
- A feature of the web page itself: its own file inside `flutter/lib/pages/`.
  `pages.dart`, its interface, grows only when the rest of the client needs
  something new. What only uses pages, such as `browser_connection.dart`,
  stays outside.
- A script run inside web pages: `flutter/assets/page_<feature>.js`, checked
  in Chromium by `tests/pages/page-<feature>.test.ts`.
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
- Windows-only code: `flutter/lib/pages/windows_web_view.dart`, behind the
  `webview_flutter` interface. Native window code: one C++ file per feature
  in `flutter/windows/runner/`, answering on the `app.relay/browser` channel
  as the Mac window does.
- `web/` is the browser fallback, maintained only (R01 in the
  [master plan](plans/prototype/master-plan.md)): keep its chat and app
  opening working and fix bugs in place; it is not split.
- Tests: `tests/<feature>.test.ts` and `flutter/test/<feature>_test.dart`.
  Tests of memory go in `tests/memory/`, of what judges answers and of
  `tools/memory-eval/` in `tests/evaluation/`, and of page scripts in
  `tests/pages/`.
  Tests of the memory evaluation and of `tools/app-trial.ts` that start Relays
  or sides go in `tests/memory-eval/`, which `npm test` leaves out.
  Shared Flutter fakes go in `flutter/test/support/`, Mac-run helpers beside
  `flutter/integration_test/fixture.dart`. Production code never imports them.

## Boundaries

- `web/` and `server/` meet only through `shared/`. Checked by the rule
  "web and server meet only in shared".
- `shared/` imports only `shared/`. Checked by "shared imports only shared".
- The service and the tools reach memory only through `server/memory/index.ts`,
  so that how Relay remembers can change with little change to the rest. One
  tie is left, in databases from before 2026-12-28: there `conversations` and
  `messages` refer to memory's `projects` by a foreign key. Checked by "memory and evaluation
  are reached only through their interface". A test of memory's own rules
  reaches inside through `tests/fixtures/memory-inside.ts`.
- Memory imports only `shared/` and `server/word-search.ts`, and asks its host
  for the rest. Checked by "memory imports nothing of its host".
- A stage of memory imports only `stages/contracts.ts`, `shared/` and
  `server/word-search.ts`: it works on the data it is given, so that one file
  can be replaced alone. Checked by "a stage imports only its contract".
  `describe()` names each stage by the hash of its file alone. `rest` beside
  them is the hash of the other files of `server/memory/`, with
  `stages/contracts.ts`, and of `server/word-search.ts`. Neither covers
  memory's host, `shared/` or the packages. The kept build of the release
  holds the first two and names the packages, but changes with every edit of
  `server/`.
- Memory and `Store` share one database connection, so that one transaction
  can cover both, but each side's queries name only its own tables. Checked by
  "the host's SQL names no memory table" and "memory's SQL names no table of
  its host", which lists memory's own tables and allows
  `server/memory/upgrade.ts`: for databases from before 2026-12-27 it reads
  `messages` and `runs`. Memory's tables have no foreign key
  to the host's: `chatDeleted` removes what they hold of a chat. Checked by
  "memory's tables refer to no table of its host".
- Evaluation imports only `shared/`, `server/word-search.ts` and memory's
  interface, and shares the database in the same way: each side's queries name
  only its own tables, and its tables have no foreign key to others. Checked by
  "evaluation imports only memory's interface", "the host's SQL names no
  evaluation table" and "evaluation's SQL names only its own tables".
- Not checked by a rule: whatever changes a value, a project, its page, or the
  project of a chat or a question does it inside `History.change`, which numbers
  it. Only the project a question starts in and the removal of a deleted chat's
  links have no number. An undone value, or one that a correction moved, goes to
  `ended_memories`. Only `history.ts` reads the values there, to rebuild past
  states for tests; `upgrade.ts` reads their order, not what they say. A Forget erases them there too, and a deleted chat those of
  its own that have no new place. An Undo keeps none without a chat. Only a value
  that a test case uses stays longer (`MemoryHost.inUse`): memory erases it when
  a change to a case in `cases.ts`, or a deleted chat, leaves it unused. An older
  release must still be able to insert: it fills `memory_versions`,
  `forgotten_memories` and `project_pages` by position, so what is new there goes
  into the row's JSON or into a table of its own. `memories`, `memory_changes`,
  `ended_memories` and `memory_reads` can get a new column, which that release
  leaves empty: what reads it must accept that, or the next start fills it
  (`made` in `upgrade.ts`).
- Not checked by a rule: a test case refers to messages and values by their ids.
  Only a report's note, what a person writes in a check and a bot's text are
  text of its own. New text there must be in the reach of `forgotten.ts`. All
  else that a person is shown or a model is given of a case is read through
  `usable.ts`, never straight from the host: it withholds what says something
  forgotten. Two places read text from the host to choose: `draft.ts` what to
  propose, whose checks hold ids and a question made of a memory's name, and
  `review.ts` which messages to offer, whose text then comes from `usable.ts`.
- Not checked by a rule: what the app of a study calls its operations and
  fields stands in that study's `study.json`, never in Relay's code. A study is
  a copy that the user keeps, so a Forget does not reach it. What the command
  prints of it, also after an error, is ids, counts, states and fixed sentences.
- Not checked by a rule: each step begins and records what memory gave it in one
  transaction (`agentContext` in `app.ts`). OpenCode asks for that again before
  every request, also for a retry and after a compaction. The plugin names the
  step in a header, which `provider-gateway.ts` takes off, so it never leaves
  the computer.
- Not checked by a rule: a release's manifest names each of its fields and takes
  none from the environment, because it is kept with the chats.
- The rest of the client reaches the web page engine only through
  `flutter/lib/pages/pages.dart`. Checked by "the page engine is reached only
  through its interface". Tests may import the files inside.
- The rest of the client reaches the test case screens only through
  `flutter/lib/evaluation/test_cases.dart`. Checked by "the test case screens
  are reached only through their interface". Tests may import the files inside.
- The web page engine imports only the client's files that the Areas table
  names, never the workspace, which passes in what a page needs. Checked by
  "the page engine imports nothing of the workspace".
- Only `flutter/lib/pages/windows_web_view.dart` imports `webview_all_windows`.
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
  Back-forward lists (`flutter/lib/pages/back_forward_list.dart`) are kept the same
  way, a VPN tab's too, but on macOS and Android, whose lists can hold what a
  form sent, none is kept of a web view once it has loaded a page with a
  password field (one added later is not seen), shown a form's own result,
  which the Mac would get by sending the form again, or sent a form in a frame.
  Android's backup leaves the lists out.
  A new kind of file per tab goes through `flutter/lib/tab_files.dart`.
- Not checked by a rule: from its start the client keeps the last two minutes
  of activity for a bug report (`flutter/lib/bug_recorder.dart`), in memory
  only and without the text the user types; a recording the user starts keeps
  typed keys too. Either reaches the server only when the user saves the
  report. Its page pictures (`flutter/lib/report_pictures.dart`), a VPN tab's
  too, page addresses and titles can still show typed words. No picture is
  taken of a page whose password field the same check sees, which leaves out
  a field in an app tab's own frame. Without a save, only the steps of
  starting a session from a report go to the server
  (`flutter/lib/report_start_notes.dart`): times, ids, outcomes and Relay's
  own words for an error, never the report's contents, an address or a token. Deleting a
  report leaves them.
- Not checked by a rule: on Android a crash report
  (`flutter/lib/android_crash_reports.dart`) goes to the server by itself at
  the next start. It holds Android's reason, the crash's message and code
  trace, and the open tabs, never the crash's memory contents or log, nor
  the activity kept for a bug report.
- Not checked by a rule: an app's own icon (`flutter/lib/app_icons.dart`)
  reaches a client only through the service (`GET /api/apps/<id>/icon`),
  which fetches its manifest's path from the app's `serverUrl` without
  credentials or redirects and passes on only a PNG; clients never fetch it
  from the app ([App icon](integration.md#app-icon)).
- `app_screen` takes no arguments. The service routes it over the Flutter
  socket to the window in the run's `tabId`, for the shared view or the
  agent's acknowledged replacement. The run must start with page context,
  the provider must accept images and the bot must have access to the app.
  `flutter/lib/agent_screen.dart` checks the focused pane and view token
  around a fresh page snapshot. Browser checks run in the page, and hosted
  apps use the [bridge check](integration.md#native-presentation). Neither
  can see a closed shadow root or guarantee detection of transient fields.
  The PNG goes to OpenCode and can persist in its session. Relay records
  the app and image type without a transferable file.
- Not checked by a rule: the agent copies an image (`browser.copyImage`,
  `flutter/lib/pages/page_image_copy.dart`) only from the Browser tab shown on
  screen, on the Mac or Windows, and never from a page with a password field
  or when that cannot be checked. The bytes come from the page itself, or for
  another site's image from the tab's cookieless fetch on its route, refused
  for an address the route does not allow and following no redirect. The file is kept with its tool
  record on the server (`tool_files`), never in the record's text, and is
  deleted with its conversation; the model gets a PNG of it, at most 2048 px
  a side and 2 MB. The agent can send that file, an app's result image or a
  screenshot to an app the chat may use, by its `relayFile` id in `app_call`
  arguments, only within its own conversation (`server/relay-files.ts`).
- Not checked by a rule: the cue that shows the agent's work inside a Browser
  page (`PageCue`, `flutter/lib/agent_cues.dart`) can be seen by the page's
  scripts, so it holds only fixed words and the page's own field and image ids,
  never text from the chat, a query or a value.
- Not checked by a rule: provider requests, the agent's model calls
  (`server/provider-gateway.ts`) and the model lists
  (`server/provider-models.ts`), use one connection selected at startup.
  By default `server/key-gate.ts` sends a pass to key-gate, which adds the key
  and checks NordVPN. In direct mode `server/provider-connection.ts` sends the
  key to a fixed HTTPS origin without a VPN check. Both read credentials from
  the data folder and keep them out of the agent, pages and logs.
- Not checked by a rule: the agent's web searches and page reads
  (`browser.search`, `browser.readUrl`) leave only through
  `server/public-web.ts`, to Parallel's hosted search server, after the
  NordVPN check. Parallel fetches the pages, so the service never connects to
  an address the agent names. Parallel sees the search goals, queries,
  addresses and questions; private addresses and signed links are refused.
  By default no key is sent. With `RELAY_WEB_SEARCH=account` the requests go
  through the model providers' connection, which adds the key; with `auto`
  they do so only while the free limit lasts. Errors never quote Parallel's
  own text.
- Only `server/filter-lists.ts` reads filter-list text; nothing from a list
  runs in a page, and ad blocking is attached only to Browser tabs. Not
  checked by a rule.
- Not checked by a rule: a device reaches the service over the user's private
  tailnet, through a forward to the service's loopback port ([Open it from
  another device](running.md#open-it-from-another-device)).
- Not checked by a rule: only a local Browser tab (`BrowserRoute.local`),
  which the user opens, reaches the localhost of the computer that runs the
  backend: on the Mac and Android through the backend's proxy with the `local` login,
  which reaches nothing else, and on Windows directly. A public page's link
  never gets a local tab, and the agent's presentations never open or move one.
- Not checked by a rule: shared files leave the service at `/files/`
  (`server/files.ts`) only under the Files rules, as a PDF, a picture or plain
  text. Where the browser says who asks (on loopback and https), another
  site's page gets none, and another port's can only open one as a page of its
  own. The client lets a device tab open that one path of Relay's own address
  (`isSharedFileAddress`) and trusts the service's checks.
- Not checked by a rule: the Flutter client talks to the service only over
  HTTP and WebSocket, and apps join only by the protocol. On the Mac every
  fetch Relay makes for a Browser tab (its PDF, its site icon, an image the
  agent copies) uses the tab's route, `WKWebView.tabFetches`, so a VPN tab's
  fetches never leave its tunnel.
  A download runs in its tab's own data store, so it should keep the tab's
  route (unverified for VPN tabs). On Windows a VPN tab runs in a WebView2
  browser of its own that sends every load to the proxy
  (`windowsProxiedPage`), so its downloads and PDFs should too (unverified),
  and its site icon and copied images are fetched through the same proxy.
  On Android, once a VPN or local tab has opened, every web view's loads pass through
  the app's tab proxy (`android_vpn.dart`), which sends a load to the backend's
  proxy only for a VPN or local login. Site icons and download requests
  outside the web view use the same route through `tabHttpClient`.
  WebView hands off a download without its body. `android_downloads.dart`
  repeats the GET of a main-frame load, or of a `download` link that the
  tab's page says it followed (`page_downloads.js`), with the tab profile's
  cookies on the same route (direct or through the backend's proxy), refusing
  further redirects. It reads a `blob:` file from the page instead.

## Large files

The structure check fails a commit that takes a file past 800 lines, or more
than 50 lines past its size recorded in `tools/structure.json`; a size may be
recorded for a file just under 800, to give it room to cross. The limit is
a prompt to look at the file, not a verdict on it: a long file whose changes
each land in one place is fine.

The session that reaches a file's limit looks at what its recent changes
cost, and reports what it found: which methods each commit edited
(`git log -p -- <file>`), and whether one decision needed several edits. One
of two things follows, and size alone decides neither:

- **Move code** when the look finds a cost: one decision edited in several
  places, a rule written out in more than one module, state that other files
  reach into, or fixes the arrangement caused. The move names what it hides
  or which repeated decision it removes. A file or `part` made only to pass
  the count is not such a move.
- **Raise the recorded size** when the changes each land in one place. The
  orchestrator or the user decides a raise, one file at a time, and the
  orchestrator tells the user of each raise it makes. Its commit records the
  file's size and a dated row below: what the look found, and what would
  change it.
  Weigh that evidence against the code as it is now; an earlier raise or
  move is not a reason for the next one.

| File | Recorded | Looked at | What the look found, and what would change it |
|---|---|---|---|
| `flutter/lib/bug_reports.dart` | 811 | 2026-12-22 | Stays whole. The orchestrator approved it when the Save report dialog's outline fix took it from 797 to 811, half of that the formatter's re-indent. Of the last five changes, three added 6 to 9 lines and two built the dialog and its form hand-off; none repeats a decision. Revisit if a change has to edit both dialogs for one decision |
| `flutter/lib/main.dart` | 802 | 2026-12-22 | Stays whole. The user recorded it when an app's Ask button took it from 787 to 802: one stream created, passed to the shell, heard and cancelled. Of the changes since 2026-12-12, most edit one region or add one owner and its listener; the two that brought in the phone bar and its hiding (`a0e1cc1`, `71985d3`) edited the shell in 15 and 10 places. Sending Ask through the workspace's change count would only move the lines to `workspace.dart`, also at its limit. Revisit when another change has to edit the shell in many places for one decision |
| `flutter/lib/pages/web_page.dart` | 1,746 | 2026-12-29 | Stays whole. The orchestrator lowered it from 1,768 after the fix that keeps a usable Browser page open past the 30-second wait (`0311fab` to `c99eb7d`). Before the fix, the four changes from `48ddcc2` to `e7d7dcc` each landed in one to three places. Whether a finish, a read or a failure still belongs to the load that waits for it was asked in three places here while the fix was built, and reviews found orders of events that they missed; that question now has one owner, `browser_load.dart`, which holds no controller: the page relays its callbacks, does the reads and asks. The 33 lines above the 1,713 before the fix are mostly that relay, the finish read the owner can ask for again, and the question put to the page at the deadline. Revisit if a callback here has to decide that question itself again. Also revisit if a platform fix needs edits across several features, or when highlights next change and the choice between PDF viewer and page can move into `page_highlights.dart` |
| `flutter/lib/pages/windows_web_view.dart` | 946 | 2026-12-24 | Stays whole. The user recorded it when rebuilding a tab's back-forward list took it from 789 to 947. The look found one cost, "the app hears nothing during a rebuild" written in five event handlers, and the change removed it: the rebuild has a delegate of its own. The rebuild needs the private controller, its request delegate and its events, and only this file may import the WebView2 package. Revisit if another feature needs a mode of its own across the page-event handlers |
| `flutter/lib/workspace.dart` | 1,650 | 2026-12-28 | Stays whole for this change. The orchestrator raised it from 1,598 when Back came to ask any page: one branch in `browserAction`, since moved into its own `goBack()`. The look found one cost in the 50 lines before it: which address a tab holds while a load is under way, overtaken or made for the agent is decided across `_loadAt`, `_present`, `openTyped`, `_reroute` and `_reloadPage`. `4c30c19` edited all five on 2026-12-28, and two fixes the same day edited four (`465c5ee`) and three (`a9ac66c`) of them again. The next change to a tab's load or address moves that decision to one owner before it adds to it; no further raise for that subject. The load of a Browser tab in a new page at an address, once written out in four places, stays in `_loadAt`. The ways an app tab loads (`_reloadPage`, `openApp`, `openSource`) still differ on purpose. Moving conversation state out first needs an interface for `_present` and `send`. Saving and restoring tabs stays in `workspace_session.dart`, a `part` |
| `server/store.ts` | 971 | 2026-12-27 | Stays whole. The orchestrator raised it from 921 when `Store` became memory's host. The look found the `MemoryHost` methods: each is short, none repeats a decision, most stand beside the table they use (`lastProject` and `setQuestionProject` stand with the conversations but use runs and messages), and `snapshot()` reuses `chat()`. Before that, its ten changes each added one table or column with its own methods, in two to four places beside that table's code, and none repeated a decision; the conversation limits and pins did the same. The orchestrator, to whom the user left the decision, had raised it to 929 on 2026-12-08; it was lowered to 921 on 2026-12-26, after the memories left. The memories left for what is now `memory/memory-store.ts` on 2026-12-25: how keys compare and who may replace a value were written both here and in `memories.ts`. Browser history with highlights is the one group with tables of its own that a `store-browser.ts` would hide: move it when a change to those tables has to read the rest of the file to be made |
| `web/App.tsx`, `web/style.css` | 1,875, 2,305 | | Maintained fallback, not split |

## Area check

Whether a part should become a module of its own, asked of the whole code at
`74c0d5f` on 2026-12-29. A part is named only for a cost its missing boundary
has; size is none. The next check raises a part again only when the code has
changed so that its reason below no longer holds. A part that gets its own
area row and import rule leaves this table.

| Part | Result |
|---|---|
| App connections: `server/integrations/`, `app-registry.ts`, `browser.ts`, `files.ts`, and the contract every app fulfils (`AppIntegration`, `RegisteredApp`), which is in `app.ts` | Proposed, small. The contract is in the file that uses the apps, so each app file imports `app.ts`, and `app.ts` imports `AppRequestError` from `integrations/http.ts`: the two import each other (types only one way, so nothing fails at run time). No bug came from it. Smallest move: the contract and the error in a file of their own. A folder `server/apps/` with a rule only if the user wants it guarded |
| Memory and project screens: `projects.dart`, `page_suggestions.dart`, `memory_saves.dart`, and the memory widgets in `workspace_dialogs.dart` | Proposed, small. `projects.dart` and `workspace_dialogs.dart` import each other, and five screens that need only the dialog frame (`WorkspaceDialog`) import the file that also holds the memory, bot and forward dialogs. No bug came from it. Smallest move: the memory widgets out of `workspace_dialogs.dart` and `projectIcon` out of `projects.dart`, since each file takes that one thing from the other. A folder would not yet stand alone: `projects.dart` takes the whole `Workspace` |
| A Browser tab's address while it loads (`workspace.dart`) | Covered by [Large files](#large-files): the next change to a tab's load or address moves that decision to one owner first. Four fixes of 2026-12-28 carry `Repeat-of: ad9f8c6` |
| Conversation state apart from tabs (`workspace.dart`) | Not proposed: moving it first needs an interface for `_present` and `send` |
| Browser history with highlights in `store.ts` | Fine: no change to those tables has needed the rest of the file |
| Which forwarded text a question may read | Fine, not proposed: the rule is partly in `store.ts` (`forwards`, `historyMessage`) and partly in the step's context in `app.ts`. It is tested, and one commit (`4ec0b5b`) changed both. Too small for a module |
| Runs and harness, provider connection, web search and VPN, tab search by meaning, ad blocking | Fine: imports go one way and none reaches back into `app.ts` |
| `wrong-answers.ts`, `relay-files.ts`, stored data, devices, app servers, releases, bug reports | Fine: each is one job and reaches memory and evaluation only through their interfaces |
| Flutter toolbar and tab search, bug recording, phone screens, desktop bar, tab keys, tab pictures and icons | Fine: one owner file each; the check found none that other files reach into |
| `split_layout.dart` with `workspace.dart` | Fine: they import each other, but `SplitTab` extends `WorkspaceTab`; one model |
| `tools/memory-eval/` | Fine: reaches memory and evaluation only through their interfaces. It also imports the provider files, `releases.ts`, `wrong-answers.ts` and `runtime.ts` directly, one job each |

## The Flutter shell

`flutter/lib/main.dart` holds startup, `RelayApp` and `RelayShell`: the state
owners and listeners, fullscreen and the banner. Each region of the window
has its own module:

| Module | Region |
|---|---|
| `address_switching.dart` | The address-switching experiment's device setting and exact open-page match on a network, which typed addresses and links opened in a new tab go to; tells the Browser's native pages to open a person's link clicks as new tabs |
| `desktop_bar.dart` | `DesktopBar` and `ToolbarSearchField` (desktop only): the one bar above the page, with Back, Forward and Reload, the shown tab's pill and its page actions, the tab strip or tab count, and the shell's buttons; the toolbar search opens in the pill's place |
| `tab_pill.dart` | `TabPill` and `VpnTag`: the shown tab's pill, with its icon, title and site, shared by the desktop bar and the phone bar; on the phone, the hold that reloads and the reload's state |
| `toolbar_search.dart` | `ToolbarSearch`: the one search for open tabs, apps not open, visited pages and typed addresses; fill-in, the list's rows and keys |
| `toolbar_search_input.dart` | `ToolbarSearchInput`: the toolbar search's open field and the list hung from it, shared by the desktop bar and the phone bar |
| `toolbar_search_list.dart` | `ToolbarSearchList`: the toolbar search's list of open tabs, apps not open and visited pages, with what Enter does above them, or below them when the list hangs above its field |
| `new_tab_page.dart` | `NewTabPage`: app search, other devices' tabs |
| `page_stack.dart` | `PageStack`: every tab's page, split panes with their title rows and buttons, dividers, drop zones, the dim behind a tab picture |
| `chat_dock.dart` | `ChatDock` and `ChatLayout`: dock, phone sheet, width |
| `chat_panel.dart` | `ChatPanel`: header with the options menu, transcript pane, the conversations beside the chat or over it, by the panel's own width, the notice above the message box, and what Esc does |
| `conversation_list.dart` | `ConversationList`, which conversations are listed, the search, bot filter and Trash, which the shell owns; `ConversationRail`, its one view, for both places; `TrashMenuItem`, the same move from the options menu |
| `new_conversation.dart` | `NewConversation`, what a chat without messages shows: recent conversations and questions about the open page |
| `chat_composer.dart` | `ChatInput`, what the next message is made of, which the shell owns; `Composer`, the message box with its page and screenshot chips |
| `provider_settings.dart` | `ModelMenu`, the message box's model, thinking effort and answer length, and `ProviderSettings`, the dialog for other models and keys; the one place that changes the provider |
| `chat_list.dart` | `ChatList`, the chat's turns laid out from the foot up, and `ChatFold`, what opens and closes in it; the one owner of keeping the reader's place while they do |
| `response_turns.dart` | No widgets: `ResponseTurn`, a question with the replies, steps and sources that belong to it; whether a step runs, is done, failed or was cut off by a stop |
| `step_words.dart` | No widgets: `describeStep` and `workingWords`, the one place that reads tool names and the shapes of their records to word a step. Another app's step uses only what that app sent: its progress message, or its description of the operation |
| `agent_steps.dart` | `AgentSteps`, a reply's steps above its answer; `StepFolds`, the owner of which steps are open or hidden |
| `answer_foot.dart` | `AnswerFoot`, the row under an answer: copy, the mark for a wrong one with its form, ask again, project and time; `TurnEnding`, how an answer that was stopped, interrupted or failed ended |
| `projects.dart` | `ProjectButton`, the shown chat's project in the chat header; `ReplyProject`, a reply's project and its correction; the Projects list, a project's screen with its page and memories, and the chat's line for a suggested page change |
| `memory_rewrites.dart` | Proposed memory changes under a reply and the dialog for editing and deciding them |
| `area_capture.dart` | `AreaCapture`: area picking and its attachment |
| `tab_search.dart` | `TabSearch`: the search of open tabs, matching by words and by meaning, open in the toolbar search or a split pane, and in the toolbar search of apps not open, by name |
| `tab_search_box.dart` | `TabSearchBox`: a split pane's tab search; the tab row, the highlight under the mouse (`HighlightOnHover`), the keyboard hand-over and `hangFromField`, the list's placement, which the toolbar search shares |
| `tab_picks.dart` | `TabPicks`: the tab search's memory, kept on this device only, of the website or app picked for each typed text |
| `tab_keys.dart` | `TabKeys` (desktop only): number shortcuts, their locks and their device-local destinations for reopening a closed tab or split, and what the last press did |
| `tab_key_feedback.dart` | `TabKeyNotice` and `TabNumberBadge` (desktop only): how number shortcuts look, in the card that shows a hold and then what the press did, and in the number on a tab |
| `previous_tab.dart` | `PreviousTab`: the order tabs and splits were shown in, kept for this run only, for the toolbar's open pages, the previous-tab key, the phone bar's previous-tab button and the phone's tab list |
| `relay_keys.dart` | `RelayKey`: the one list of Relay's own keys that work while a Browser page has the keyboard. Each handler matches its key from it, and the Mac window (sent the list by `page_keyboard.dart`) and the Windows web view take them from a page by it |
| `bug_reports.dart`, `report_description.dart`, `report_form.dart` | Report dialogs and saved attempts, the description field with its expandable capture summary, and the embedded app form that requests one report |
| `report_start_notes.dart` | `ReportStartNotes`: the steps of starting a session from one opened report dialog, for reading a failed start on the server |
| `shown_page_traces.dart` | `ShownPageTraces` (desktop only in effect): tells each Browser page whether its tab is shown, which the background's page trace follows |
| `report_pictures.dart` | `ReportPictures`, which pictures the shown pages for a bug report, and `ReportPicture`, one in a saved report |
| `workspace_menu.dart` | `WorkspaceMenuItems`, `WorkspaceMenu`, `ShellActions` and `WorkspaceAction`: the menu's entries as `MenuEntry` data that the dropdown and the phone's Tools sheet each draw, its dropdown, dialogs, bug reports, and the shell's tab and chat controls; `MenuOwners`, the owners whose settings the menu shows, which `RelayApp` holds |
| `phone_bar.dart` | `PhoneBar` (Android only): the phone's one bar below the page, with its previous-tab button, and the tab list and Tools sheets it opens |
| `phone_tab_list.dart` | `TabListSheet` (Android only): the open tabs by last use with Close on each, a closed tab's row sliding away, the search and a new tab at the foot |
| `phone_tools_sheet.dart` | `ToolsSheet` (Android only): the workspace menu as tiles in the right thumb's reach, a submenu's settings in their place, and the shown tab's actions at the foot |
| `page_switch.dart` | `PageSwitch` (Android only): on a tab switch, the page left behind sliding out and fading, and the shown page sliding in |
| `phone_reload.dart` | `PhoneReload` (Android only): the phone's reload of the shown tab, the old page's picture that stands in for an app tab while it reloads, and the state the pill, the bar's line and the page show |
| `phone_keyboard.dart` | `KeyboardOverPage` and `KeyboardLift` (Android only): the on-screen keyboard slides over the page, which keeps its size, and the phone bar and chat sheet rise with it for Relay's own fields |
| `phone_bar_hiding.dart` | `PhoneBarHiding` (Android only): the phone's bar sliding away while the shown page scrolls down, and back on a scroll up, at the page's top, on another tab or with chat alone |
| `top_bar_hiding.dart` | `TopBarHiding` and `TopBar` (desktop only): Hide top bar, the desktop bar sliding out of view |
| `android_screen_notes.dart` | `noteScreenOnAndroid` and `androidScreenState` (Android only): what a blink of the whole app can coincide with, noted for bug reports, and the versions, the memory and how the phone is, which a saved report names |
| `android_late_drawing.dart` | `noteLateDrawingOnAndroid` (Android only): the seconds in which a frame came late, with what Relay and the window drew and how the phone was, noted for bug reports; it hands on each second's frame rate |
| `android_frame_rate.dart` | `FrameRate` and `FrameRateLabel` (Android only): Show frame rate, the last second's frame rate live on the screen |
| `android_full_screen.dart` | `FullScreen` (Android only): Full screen, the status bar hidden |
| `back_swipe.dart` | `BackSwipe`: the system back (sent only on Android, so no `Platform` check) closes the open toolbar search, then the conversations over a phone's chat, then that chat, then goes back in the page, a website or a connected app |

On Android the shell shows `PhoneBar` below the page in place of the desktop
bar, and its hiding (`phoneBar`, a `PhoneBarHiding`).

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
