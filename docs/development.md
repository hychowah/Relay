# Developing Relay

How to build, test, measure and publish Relay. Read [AGENTS.md](../AGENTS.md)
and the [master plan](plans/prototype/master-plan.md) first. Paths, addresses
and other details of one machine stay in the local machine notes that AGENTS.md
names, outside the repository.

## Before a change is merged

Run from the repository root:

```sh
npm test
npm run build
npm run lint
python3 -I -m unittest discover embedder
python3 tools/check_records.py
python3 tools/check_structure.py
```

For a change to the Flutter client, also run its [checks](#flutter-client).
The embedder's tests use fakes and need neither its packages nor a GPU.

`npm test` leaves out the tests of the memory evaluation and of
`tools/app-trial.ts` that start Relays or sides. Run them too after any change to
`server/memory/`, `server/evaluation/`, `server/integrations/`,
`tools/memory-eval.ts`, `tools/memory-eval/`, `tools/app-trial.ts`, `shared/provider.ts`, or
`agent-tools.ts`, `harness.ts`, `provider-*.ts`, `releases.ts`, `runtime.ts` or
`word-search.ts` in `server/`, with a
[`TMPDIR` outside any checkout](#memory-evaluation):

```sh
node --import tsx --test tests/memory-eval/*.test.ts
```

## OpenCode upgrades

**Actions → OpenCode upgrade** checks npm on Mondays at 03:17 UTC. Choose
**Run workflow** on the default branch for an earlier check. The schedule
runs from the default branch. To let the workflow open drafts,
enable **Settings → Actions → General → Workflow permissions → Allow GitHub
Actions to create and approve pull requests**.

When both packages have the same newer stable version, the workflow prepares
the CLI and plugin pins, the CLI script permission, the plugin’s exact Effect
dependency and the lockfile. It downloads dependencies with scripts disabled.
The CLI rebuild, type check and focused tests run in offline containers with
synthetic providers. One chat goes from the pinned version to the candidate
and back. Its timings and scripted token counts in the log do not measure
real model performance.

Read the run summary for failures and changes to the system text around
Relay’s instructions. A separate job with write access opens a
draft with the tested files, or links the existing open PR. Before merging,
review the upstream changes to hooks, instructions, permissions and providers.
A synthetic chat cannot establish that a live store can be downgraded.
[Back up the records](running.md#keep-your-data) before deploying an upgrade.
Live evaluations need separate spending approval.

## Structure and records checks

The pre-commit hook in `tools/hooks/pre-commit` runs
`python3 tools/check_structure.py --staged` and then
`python3 tools/check_records.py --staged`, then the [lint and format
checks](#lint-and-format), and stops the commit when any fails. A fresh clone
turns it on once, for all its worktrees:

```sh
git config core.hooksPath tools/hooks
```

The structure check stops a file over 800 lines from growing more than 50
lines past its size recorded in `tools/structure.json`, and keeps the
boundaries in the [architecture map](architecture.md). A broken boundary is
fixed by moving code where the map says. A size failure asks for a look at
what the file's changes cost; the map's
[Large files](architecture.md#large-files) says when code moves and when the
orchestrator or the user raises the recorded size. `python3 tools/check_structure.py --report`
lists the large and the recorded files and how much each may still grow. After
a change shrinks a large file, run `python3 tools/check_structure.py --update`:
it only lowers or removes recorded sizes, and the result is committed with the
change.

## Lint and format

`npm run lint` runs [Biome](https://biomejs.dev)'s linter over the TypeScript
and JavaScript, with the rules in `biome.json`; a warning fails it. A rule is
off there when the code uses its pattern on purpose, and the accessibility and
hook-dependency rules are off because they concern only the maintained web
page. The two promise rules are still experimental in Biome 2.6.9 and miss a
promise that comes from a library's types, such as `node:fs/promises`.
Biome's formatter is off: a first pass rewrites nearly every file and grows
the large files past their recorded sizes.

Dart is formatted with `dart format` at its default width; the
[Flutter checks](#toolchain-and-checks) include it.

The pre-commit hook runs the lint check when a commit stages TypeScript or
JavaScript, with the Biome that `npm ci` installed, and checks the format of
the Dart files a commit stages. It takes `dart` from `PATH`, or from the
Flutter SDK a clone names once:

```sh
git config --local relay.flutterSdk /absolute/path/to/flutter
```

## Bug reports and requests

Relay keeps what happened in the last two minutes, so a problem seen once can
be reported: press **Report a bug you just saw** (the flag at the top right;
**Report** under Tools on the phone). To show a problem step by step instead,
press the record button beside it, reproduce the problem or show the screen in
question, then press the red record button again. Choose **Bug** or **Request** (something new, or a change to something that
exists) and describe it. A recording holds your actions, the keys you press
until you press stop, each server request and reply (a repeated poll reply is kept once; Browser history and highlight
requests are left out, though addresses typed in the toolbar's search box are
still recorded as navigation), error messages, the open tabs and a screenshot
of the whole window, at most 2,000 pixels on its longest side, with each shown
page's own snapshot in place (a page that cannot be captured shows as a grey
area marked "Page not captured"). Pixels are not redacted, so the picture shows
whatever was on screen. Each key is named with the modifier keys held, such as
Ctrl+Shift+F, so text you type can be read back from the report. Keys typed in
a field that hides its text, such as a password, are left out.

The two minutes before a report are kept in memory only (`BugRecorder`), and
nothing leaves the device unless you save. Discard and a save start them again
from empty; closing the dialog goes on. Being always on, they hold less than a
recording:

- Characters typed are counted (`typed 12 characters`), in Relay and in pages;
  shortcuts and keys such as Enter keep their names. Chat messages and typed
  addresses are counted too, and an app's page context is left out.
- A request keeps its method, path without the query, status, reply size and
  time, and the reply itself only when it is an error.
- Only shown Browser tabs are traced, lightly: the mouse at most once a second
  and at each press (`state: "pressed"`) with the item under it, and no notes
  of the page's own code scrolling, since its methods are left alone.
- At most 2,000 events and the newest 20 page pictures. A text is cut to 500
  characters, and an event still over 4,000 keeps only its simple fields, with
  its size as `leftOut`.

A picture, a page's address or title and an error message can still show words
you typed, and every report you save gets the server's record of the open
conversation, messages in full. The saved report has `background: true`. The
rest of this section describes a recording; the background has the same page
pictures, load notes, touch notes and app activity, within the limits above.

On the desktop the recording also holds a trace of each loaded Browser tab,
which Relay cannot otherwise see inside: the link or item under the mouse each
time it changes or the mouse leaves the page, the mouse position about five
times a second and every jump over 40 pixels, scrolling with the content's
height, wheel input, the page's focus, size and visibility, and each time the
page's own code scrolls or focuses an element (at most every 100 ms per
element), with the value and where in its code the call came from. Elements
are named by tag, id, role, label (`aria-label`) or first 40 characters of
text. Each key pressed in the page is named as Relay's are, with the element
it went to. Keys typed in a password field (`input[type=password]`) are left
out, except in one inside a closed shadow root, which the trace cannot see.
Text already inside input fields, text areas and editable elements is not read,
but a name can still hold text the page shows elsewhere: an editor drawn from
plain elements, a preview, a suggestion or a sent message. The trace's first note keeps the page's full address, query
included, and stack lines keep the addresses of the page's scripts; the
service hides paths, queries and fragments of local HTTP and HTTPS links
in the saved report text. Tokens in other addresses and in pictures can stay. A
page's own scripts can send notes too: Relay takes only the trace's kinds of
note and fields, the address cut to 2,000 characters and other text to 500 or
less, at most 6,000 characters a note as saved; the report counts other notes
as refused. A recording holds at most 1,000 page notes, letting the oldest go,
and 2,000 events in all, a few minutes with the mouse moving over a page; the
report counts the events it let go. A **stop pressed** action marks the end of
the reproduction.

The recording also takes small pictures of the pages on screen: at the start,
after another tab shows, when its page has loaded or failed to, every five
seconds while a Browser page is still loading, and after an error, at most
about one a second.
Each is a JPEG at most 1,000 pixels wide (on Android, 1,000 on its longer
side), usually some tens of KB, of the page alone, without Relay's own bars
or chat. A picture the same as the tab's last is left out, and past 20 the
recording keeps the first and the newest. A page with a password field is not
pictured, but the check cannot see a field in another site's frame, such as an
app's in its tab; the screenshot at the end still shows whatever was on
screen. A **picture** event marks when each was taken and names its file.

The recording also notes how far each Browser page's load gets: **load
started**, then **load finished**, **load failed**, or **load cut off** when
the page closed first. After 30 seconds on a new or restored page or a
typed address, Relay gives the document one second to confirm it has
arrived. An `interactive` or `complete` document at the tab's new address
can keep loading its files. Relay uses its title and checks the document's
start time when available so an old page changing its own address cannot
confirm a typed load. The original deadline still applies to agent
requests and when the previous document could answer instead, as on a
reload of the same address or when another load was underway or failed.
On Windows, typing a download address while such a page is still loading
can show a timeout even when the download succeeds.

Every five seconds during a load, **load waiting** gives the time so far, the web
view's own percentage, and what the document on screen answers: its address,
its state, when its site answered (`answeredMs`), and how many files have come
and which have not (`waitingFor`, the first 10, without query or fragment). An
address of `about:` or the page before means the site's page has not arrived;
the new address with files waiting means it is there and those files hold up
its finish; `no answer` means the document's scripts were stalled. A reload in
place keeps the address: there the old page still answers while its state is
`complete`. The list is a hint: see `flutter/assets/page_load.js` for what it
cannot see. Each of these notes also keeps the tab's full address, query
included.

On Android the recording holds a **Page touch** note for each touch sequence
(first finger down to lift or cancel) that a page's web view receives: where
it began, how far the first finger moved (`dx`, `dy`), its moves, time and
most fingers, whether it ended with a lift or a cancel, and `unfinished`: how
many earlier touches on that web view never ended with a lift or a cancel
before the next one began. `fps` is how often the window drew a second while
the finger was down, null for a touch under 0.1 s: a finger that moves should
come near the screen's rate, and one that rests draws little. Until a VPN
tab's route is ready, Relay records touches without asking the page to run a
script, so the note omits `answerMs`. Otherwise the note includes `answerMs`, how long the page
took to answer a trivial script after the touch, null with no answer within
two seconds, and on an app tab `hostPresses`, the presses Relay's host page
got on itself, outside the app's frame, since it opened. Full swipes ending
with a lift on a page that did not scroll put the fault in the page; a
cancel, an `unfinished` count or no note for a touch put it in Relay. A null
`answerMs` means the page's script was stalled. Scrolling inside a page, such
as an app tab's frame, is not seen.

On Android, **screen** notes say what a blink of the whole app can coincide
with, at the phone's own time: **app started**, **resumed**, **paused** and
**stopped**; **surface made**, **sized** and **destroyed**, the surface
Flutter draws on; **first frame drawn** on a new one and **drawing stopped**;
and **page shown** and **page hidden**, a tab's web view going on or off the
screen (hidden, and shown again, only with native layers: without them Android
keeps a hidden tab's view in place); and **network changed**, with the kind of
connection before and after (`from`, `to`), never a network's name: `Wi-Fi`,
`mobile`, `Wi-Fi and mobile`, `none` or `other`. `VPN over` one of the first
three is the phone's own VPN app, such as Tailscale, not a tab's route; `VPN`
alone means that Android names no network under it, as when the phone has no
connection while its VPN app stays on.

A saved report's `client.android` has the Relay, Android and WebView versions,
`nativeLayers` (whether Hybrid Composition++ is in use), `phoneDark` (the
phone's own theme, whose colour is behind Flutter's surface), `network` (the
kind of connection as the report was saved), and `graphicsMb` and `totalMb`,
the memory Relay held then (Android measures it at most every few minutes and
repeats the last figures in between), and `hz`, `heat`, `powerSaver`, `freeMb`
and `lowMemory`, how the phone was (see `phone` below). `client.android` is left out when the
phone does not answer within three seconds. No note sees the blink itself. Save a report within two minutes of
one, without leaving Relay first, and read what stands at that moment. What
each pattern would suggest, none yet seen on a phone:

- **app stopped**, then **surface made**, and **first frame drawn** late: the
  phone may have shown the empty window as Relay came back.
- **surface destroyed** or **drawing stopped** while the app stayed resumed:
  Flutter's own drawing broke off.
- **page hidden**, then **page shown**, with no tab switch, **expand
  conversation** or **show workspace** between them: Flutter may have dropped
  the page's native layer for a moment.
- **network changed**: a page may have lost what it was loading, such as a
  picture. That alone does not blank Relay's own bar. `none`, followed at once
  by another kind, is Android passing from one network to the next, not a time
  without a connection.
- None of these, with a `graphicsMb` much higher than after a restart: memory
  for drawing may have run short ([a suspect](plans/flutter/android.md#known-gaps)).
- Blinks that start as a page that draws all the time opens, go on after a tab
  switch and end as it closes, as the user described: the page's own drawing
  is likely part of the cause. **page hidden** says only that Android no
  longer shows the page. By Chromium's source, WebView does not tell the page
  so, and a canvas that a worker draws may go on at the full rate.
- Notes that begin with Relay's own start: Android had ended Relay and it
  started again. The first of its screen notes are lost.

On Android 12 and later, a **late drawing** note marks each second on screen
in which a frame came late or the main thread was held (the second is over
1.1 s long). A smooth second leaves none. It stands at the second's end:

- `relay`: Flutter's own frames: `fps`, how many were `late`, and the longest
  wait for the main thread (`waitMs`), build (`buildMs`) and raster
  (`rasterMs`).
- `window`: all that the window drew, with native layers the pages' frames and
  one for each of Flutter's: `fps`, how many were `late`, and the longest
  one's time (`longestMs`), wait for the main thread and graphics time
  (`gpuMs`).
- `phone`: the screen's rate (`hz`), `heat` in Android's words, `powerSaver`,
  memory left for all apps (`freeMb`, `lowMemory`), and what Relay used in
  that second, without its pages' own process: processor time (`cpuMs`), and
  how long the main thread ran (`mainRanMs`) and waited for a processor
  (`mainWaitedMs`). The last two are null on a phone that hides them.

A low `fps` alone is no fault: a still screen draws nothing. **Show frame
rate** shows the higher of the two figures live, about a second late, and
redraws the screen each time it changes.

To find why Relay felt slow, save a report within two minutes and read those
notes beside the touches. Read `nativeLayers` in `client.android` first. When
it is false, as before Android 14 or in a build with `--no-enable-hcpp`,
Flutter copies each page into its own frames, which its documentation calls
janky for fast scrolling: lag may be the price of that build. The `fps` of
`window` is then near 0, so ignore `window`: read a touch's `fps` for the page,
and `relay` for what Flutter drew. No note measures a page that stays a steady
distance behind the finger. Only the first of these patterns has been seen on a
phone:

| Pattern | Look at |
| --- | --- |
| `nativeLayers` false, `relay` late every second, high `waitMs`, low `buildMs` and `mainRanMs` | The build: pages copied into Flutter's frames. What holds the main thread is unproven |
| High `buildMs` | Relay's Dart code |
| High `rasterMs` | Flutter's raster thread or the graphics chip |
| High `waitMs` or a long second, low `buildMs`, high `mainRanMs` | Other work on the main thread, Relay's or the web view's |
| `window` late with few of Relay's own frames, with native layers | The page's drawing, more so with a high `gpuMs` |
| A swipe with a low `fps`, or a slow or null `answerMs`, without late notes | The page's script or its own process |
| High `mainWaitedMs`, `heat` above `none`, `lowMemory` or `powerSaver` | The phone |
| None of these, and a request with a high `ms` | The server |

The end of a page's own process is not noted: WebView then closes Relay, and
the [crash report](#crash-reports-on-android) tells of it.

Registered v2 apps can add named actions and outcomes to the same timeline
through the [bug recording protocol](integration.md#bug-recordings). These
and Android's touch notes share the 1,000-note allowance with Browser pages.

A saved report also lists, for each Browser tab whose ad blocker refused loads
on its current page, the first 100 refused addresses without their query or
fragment. Pages often break while they load, before recording starts, so the
list covers the whole page, not only the recording.

The service saves it as `bug-reports/<time>-<id>.json` (with a `.png`, and
`<time>-<id>-<number>.jpg` for each page picture)
in `RELAY_DATA_DIR`, adds its own record of the conversation and replaces API
keys and other secret fields with `[redacted]`. Reports contain conversation
text, so they stay with the runtime data, outside the repository. Choose
**Reports** in the workspace menu to read them: each shows its description,
screenshot (click it to open it full size), the loads the ad blocker refused,
and a timeline of events that expand to their full details.

The chips above the list show all reports or one category; the chip under a
report's description moves it to another category. Mark a report solved with
the circle beside it (click again to reopen it); the header counts open and
solved reports. The bin button deletes the report and its pictures. The
report file saves `status` (`open` or `solved`) and `category` (`bug` or
`request`; older reports without one are bugs).

The recorder notes the focused tab and app ID at start, on changes and at
Stop, including the selected pane of a split. `stoppedAppId` survives event
truncation. Earlier reports without this field require a manual choice.
The save dialog shows the source app when known. Expand the event count
under the description to see what the report includes. The conversation
saved with the report is the one selected at Stop.
With a [report form](integration.md#report-forms) configured, **Save only**
keeps the report in Relay and says that no session started. The app's start
button saves first and shares the selected report. Open it later in **Reports**
to revisit each session or start another. If a start is unconfirmed, check the
app before retrying. Marking solved stays manual. Deleting a report removes its
links and leaves the receiving app's copies and sessions intact.

The recording ends before the save dialog opens, so the steps of a start are
noted apart from it, one JSON line each in `bug-reports/starts.jsonl`, also
when no report could be saved. Look up the report's id or the time, then read
the lines with the same `dialog`. A working start reads **form shown**, **start
pressed**, **report saved** (not for one that already was), **report read**,
**picture read** (when it has one), **attempt recorded**, **report sent**,
**outcome received** and **form closed**; an **error** line says what failed
and how (`Relay answered 502`, `Timed out`). **save only pressed** without
**start pressed** means that no start was asked for. The app's answer is kept
only as `started`, `failed` or `unknown`; anything else reads `invalid`. **form
closed** with neither an **error** nor an **outcome received** after **start
pressed** means that the dialog went away during the start. Steps already under
way can still follow **form closed**; after **save only pressed**, **report
saved** can be one of them. An **outcome received** after a `Start unconfirmed`
error came too late: the report's attempt stays `unknown`. Notes that cannot be
sent wait in memory for the next one, so they are lost if Relay quits first.

### Memory rewrites

When `memory_save` returns a `proposalId`, the proposal waits in the chat's
`memoryRewrites`. `POST /api/memories/rewrites/:run` takes `action` (approve
or dismiss) and `changes`, each with a `proposalId` and optionally edited
`content` for approval. A stale decision returns 409 and changes nothing.
The tool record keeps the proposal in its input and the decision and time
in its output. Approval adds the new version there and in memory, with the
earlier version's ID, source message and time, proposal ID and whether the
user edited it. That numbered change belongs to the user. Forget clears
the text from the records as it does for other saves.

### Answers marked wrong

`GET /api/wrong-answers` lists the answers marked with **This was wrong**, by
the user or the agent, and those whose project the user corrected, newest
first. Each has its question, the note, the memory values, project page and
model of each step with its time (`given`), how the checks after the reply
ended (`memoryChecks`), the run's project with who chose it and what it
was before a correction (`first`), and the run's tool calls. Look for the first
step that failed: was it saved, saved in time, in scope,
searched for, found, given to the model, read correctly? Judge the answer by
what was available then: a missing value whose `savedAt` is after the time (`at`)
of the last step came too late. An empty `given` means that Relay recorded nothing, as for runs
before 2026-12-25, and "not recorded" that Relay did not keep it then or
that the check is not over; a value undone or forgotten since shows only its
id. Forgetting also takes the value out of the recorded memory searches,
saves and forgets, which then hold only the memory's name. The page is as the
step was given it. It has only its version when Relay has no copy: that page was
saved before 2026-12-26 and since replaced, or a memory of the project, or of
no project, was forgotten since. A copy saved after a forget can still hold the
value, when the page went on saying it in other words, in a line reformatted
since, or in one the user chose to keep. An undone value stays privately in
memory's history, for tests, until the user forgets it for good or its chat is
deleted. One without a chat, also one written or edited by hand, is erased by
the Undo. One that a test case uses stays until none does.

This list joins steps in a row that were given the same. The records behind it
say more, for code only so far. `store.memory.record(runId)` has a row for each
time memory gave values: the step, whether it was its workspace text, a tool
or the check, the numbered state it read (`position`, for `stateAt`), the release,
and the ids of what was found, given and left out. It also has what the run
saved, and in `missing` what nobody recorded. `store.steps.of(runId)` has each
step, which is one request for the answer, with what the provider answered and
the message it wrote. A compaction and the check after the reply are no steps.
There, null reads "unknown" for the answer and "not recorded" for the message, as
for the first half of an answer that broke off. `store.releases` has the
manifest and the source files of each release that ran.

Each mark, and each corrected project, also becomes a private test case, one for
an answer. **Workspace menu → Test cases** lists them and opens each for review,
on a computer only (`flutter/lib/evaluation/`, opened by `test_cases.dart`). It uses
the routes below: `GET /api/cases` lists them, with who reported each, how and
when, and whether a confirmed one is kept for a first use, and
`GET /api/cases/:id` gives one. A case has its reports, which stand apart from its `inputs`: what the step that wrote
the answer had, by ids, so that nothing saved, edited or released later gets in.
Without a record of the step, `step` and `cutoff` are null. The report and the
case, still "preparing", are written in one transaction. Relay prepares it once
no reply is under way, or after its next start. Taking back the marks withdraws
a case that nothing else supports, which keeps the reports with their notes. One
that is not prepared yet goes with them.

While preparing, Relay proposes checks by fixed rules (`draft.ts`), without a
model: it looks for a value that the user had said before the question and that
the model was not given. It proposes that value as right, the one given in its
place as wrong, the same question in a fresh chat, and what must stay as it is
beside it. When it finds none, a person names the message that decided the
matter (`PUT /api/cases/:id/source`): one of the user's own from before the
answer. `GET …/messages?q=` offers such messages from chats with the same bot,
at most 20: those that fit the words best or, without words, the newest. A
proposal is no verdict. Only a person verifies checks (`PUT …/checks`) and
confirms, keeps for later, defers, dismisses or withdraws the case
(`POST …/review`). Each of these names the `version` it saw. A case can be
confirmed once a verified check can be used, and an edit that leaves none makes it a
candidate again. `POST …/split` makes a second case of the same answer, for
another problem with it, and gives it some of the reports, never all. In a case
with one report, a second problem gets a check of its own instead. `DELETE`
removes a case but not the mark.

Each part of a case, its `inputs`, `expected` checks and `membership`, has
versions with numbers of its own. `missing` says what each kind of replay lacks,
worked out at each read: `retrieval` finds and picks the values again, `manager`
also saves them again. Each is what a [private
comparison](#compare-on-your-own-test-cases) of that name tries. A case shows
only why it is `unavailable` while its chat is in Trash, or when its question
was put in another project and no report of the case is about that.

A forget reaches the cases (`forgotten.ts`). It takes the value out of every
note and check that says it, and out of all that a person wrote in a case about
that value. Messages that say it stay in their chats, but no case shows or uses
them again. The same holds for a page, for the words of another value, for the
reply of a run under way, and for one from before the forget that is recovered
later. It goes by words, and rather takes too much than too little: any text
with the same quantity, such as 18 mm, counts as saying it, and so does a line
with the memory's name and one of its numbers, or with most words of a value
without a quantity. A small number alone, or a value that has only common words
beside the name, such as "no" or "on", counts just in a line that also has a word
of the name. In a case about something else it does not see the same said in other
words, 18 millimetres for 18 mm, 2,500 mm for 2.5 mm, or "No support needed" for
"no" under the name "supports". A year counts alone, so that a forgotten
28 December 2026 takes every note that says 2026. The agent's notes are not kept
in a chat that had something forgotten in it, since the agent still has that
chat before it. What is said or saved after the forget counts as said again, also
by the agent, or in a page or a bot that the user saves with the old words still
in it.

An undone value that a case uses stays when its chat is deleted, and is erased
once no case uses it. Automatic clean-up, and Clear in **Stored data**, keep
the chats that a case needs. A dismissed or withdrawn case needs nothing, so
what it used can go, and stays gone if the case is opened again. A deleted chat
takes its cases along. **Stored data** lists the cases as **Test cases** and
can clear them.

There are no cases, only marks, where the data folder lies in a Git checkout, as
`runtime/` does, or is open to other accounts. To try them, point
`RELAY_DATA_DIR` at a folder of your own outside every checkout. The Relays that
the [memory evaluation](#memory-evaluation) starts make none.

### Crash reports on Android

When Relay on a phone (Android 11 or later) crashes, stops responding, or is
killed while on screen, its next start saves a bug report by itself, from
Android's own record of how the app ended. A crash is an error event with
Android's `reason` and `status` numbers (`ApplicationExitInfo`), the memory
last measured (`pssKb`, `rssKb`), and for a native crash its message, signal,
thread and code trace; a freeze has the start of Android's trace, main thread
first. The workspace is the tabs saved last when that start began: those of
the crash, unless an earlier start could not send the report. The last two
minutes of activity are gone: they were in memory.

To tell a page's fault from Relay's own:

- A crash message about the "Render process", often with an event **A web
  page's process ended**: a page's process crashed, and WebView then crashed
  Relay because nothing handled it.
- Reason 2 with status 9 (killed by a signal) and `tellsMemoryKills` true:
  most likely a page's process was killed for memory, and WebView then killed
  Relay. Android does not show Relay that process's end. With
  `tellsMemoryKills` false, it can also be Relay killed for memory.
- Reason 3: Android killed Relay itself for memory. WebView draws in Relay's
  process, so a page's graphics count there.
- Any other native crash: read its trace.

Android keeps only the last few ends, and the first start of a build with this
feature reports the crashes it still holds. A report that cannot be saved is
sent at the next start.

## Measure the service's performance

Run `npm run perf` on Linux (WSL) from time to time to see how speed changes
as the project grows. It is not a test and has no pass or fail. In about 10–45
seconds, depending on machine load, and with no network or API keys, it seeds
a temporary database with synthetic conversations, memories and a
2,000-message conversation. It then measures server startup, the median time
and response size of the main HTTP reads (including the conversation list,
its search, and `GET /api/conversations/:id`, which the Flutter client polls
every second when idle and every 200 ms while busy. Unchanged polls return 304. The measure sends no
`If-None-Match`), the median message round trip with the scripted provider,
server peak memory, and the web build's JS and CSS sizes. The round trip moves
in roughly 100 ms steps because the server polls the agent harness, so it
shows only large slowdowns. Add `-- --skip-build` to leave out the web build.

For a completed reply, compare the run's server timestamps in the conversation
snapshot. `startedAt` marks run creation, `admittedAt` the OpenCode prompt
receipt, `firstTextAt` the first nonblank assistant text seen by Relay (if any)
and `finishedAt` completion. These include polling delays. They cannot measure
the provider's first token or the client's first paint.

Each run is saved in `tmp/perf/` and the table shows the change from the
previous run. Sizes and memory more than 20% larger are marked; timings are
not, because they vary by tens of percent between runs. The numbers depend on
the machine, so compare runs from the same machine. Each run also records the
machine load and warns when it was busy; repeat such a run on a quiet machine.
For the Flutter client, see [Measure the client's
performance](#measure-the-clients-performance).

## Web search check

To see what the agent's web search finds and costs, run it live on six public
questions, with NordVPN connected:

```sh
node --env-file-if-exists=.env --import tsx tools/web-search-check.ts
```

It uses the Browser's own operations and the settings in `.env`, so its 6 to
12 requests are billed in `account` mode, and at the free limit in `auto`
mode. For each question it prints the first page from a primary source and its
rank, whether the search's passages held the fact or a page read was needed,
the characters returned, the time, the number of calls and the kind of
failure. Each run is saved in `tmp/web-search/`, without page text. It
measures finding the evidence, not the model's answer. The tests use a local
stand-in and stay offline.

## Tab search evaluation

How well a tab search model finds pages, measured on the synthetic set in
`tests/fixtures/tab-search-eval`: 51 pages in English, Japanese, Simplified
and Traditional Chinese, and 130 labelled queries, half for tuning and half
held out. Run it after changing the engine, the client's ranking, or a model.
It needs the engine set up as in [Running Relay](running.md#tab-search-by-meaning)
and about a minute a model:

```sh
RELAY_TAB_SEARCH_PYTHON=<venv>/bin/python node --import tsx tools/tab-search-eval.ts qwen3-embedding-0.6b
```

The recorder runs the service's own engine and routes. It prints the load
time, GPU memory and timings (warm queries, queries while pages index, page
indexing, the similar route) and saves every query's scores in
`tmp/tab-search-eval/<model>.json`. Then run
`tools/test-flutter test/tab_search_eval_test.dart` ([test
limits](#toolchain-and-checks)). For each recorded model it prints recall at
1, 3 and 8, MRR, nDCG at 8, the share of unrelated queries that list
anything, cross-language recall at 3, typo top 3 and exact-title top 1, for
meaning alone, words alone and both through the real `TabSearch`. It picks
`related` on the tuning half (best recall at 8 less false positives) and
lists held-out misses. Copy `related` into the model's row. The test fails
only on a broken set: a model's misses are reported, not fixed by changing
the set or the threshold. The current numbers are in the [model
decision](plans/prototype/phases/phase-02/decisions/0001-tab-search-model.md).

## Memory evaluation

Shows what a change to Relay's memory, or another model, makes better and
worse, before you keep it. It holds the made-up conversations in
`tests/fixtures/memory-eval/cases.ts` with each side, and compares what each
saved and answered:

```sh
node --import tsx tools/memory-eval.ts [--max-usd 1.50] <side> [<side> ...]
```

A side is `model[:times][@checkout]`: how often to run each conversation (1)
and the folder of the version of Relay (this one), which needs its own `npm ci`.
So `deepseek-flash:4@../old deepseek-flash:4` compares two versions, and
`script-late script-broad` is a free try with scripted models. The paid models
and their prices are in `server/provider-budget.ts`. They need `--max-usd`,
which holds for the whole command, and `RELAY_DATA_DIR`, where Relay's provider
pass is read; nothing else there is. Look up the prices before a paid run. The
command prints what it spent, however it ends. The agent program tells each
model the path of its temporary folder, so for a paid run `TMPDIR` must not
point under your home folder, whose path holds the name of your account.

Each conversation gets an empty Relay of its own, four at a time (about 1.5 GB
in all), that can reach neither the live data nor any address off this
computer except its model. It writes `report.html`, the page to decide from,
and `result.json`, with every reply and what Relay recorded, to
`tmp/memory-eval/<time>/`; `result.json` is written after each conversation,
so a stop keeps those before it. For each wrong result the page names the first
step that failed: no answer came, the decision was not saved, it was saved in
the wrong project or for the wrong case, something was saved that was not
decided, it was saved too late, it was not given to the model, or it was given
but not used. When that version did not record the step, the cause is unknown.
Relay's own scorer (`server/evaluation/score.ts`) judges each part by itself, so
a right answer beside a late save shows both. A check that the text alone does
not settle, such as a value saved under another name, is in no total: read it
to judge. An answer is right by itself only when it says the value and nothing
else but its name, its condition and its project, each whole, and a few neutral
words (`neutral` in `rubric.ts`), so "20 mm is too big" waits for you, and so
does a right answer that says more. When the value says more than an amount,
such as "at most 20 mm", the answer must say it in those words.
A run that did not finish counts nowhere, and the command then exits with 1.
That is one whose provider kept failing, or one with a request that the
connection refused or that did not fit under the spending limit. A request
under way counts at its worst case, so leave room for four conversations.
After a refusal no new paid run starts: with that provider, or at the limit
with any.

[Before a change is merged](#before-a-change-is-merged) says when to run the
tests in `tests/memory-eval/`.
The tests of studies, also those in `npm test`, need a `TMPDIR` outside any checkout, since a study inside one is refused.

### Compare on your own test cases

Two versions of memory on the [cases](#answers-marked-wrong) that you have
confirmed. `retrieval`: could Relay have found better evidence in what it had?
`manager`: would another version have saved the right thing in time? Nothing
leaves this computer and nothing costs money, unless a side of `manager` names a
real model and you allow it.

```sh
node --import tsx tools/memory-eval.ts --private retrieval [--case <id>] <side> <side> ...
node --import tsx tools/memory-eval.ts --private manager [--case <id>] <model>[:times]<side> <model>[:times]<side> ...
node --import tsx tools/memory-eval.ts --open <id>
node --import tsx tools/memory-eval.ts --rescore <id>
```

Name two to four sides. A side is `[@build][+memory=build][+stage=build]`, and in
`manager` it starts with the model that answers, `<model>[:times]`. A build is a folder or the
start of the id of a release that Relay kept, and is this checkout when left
out. So `@. +ranking=../other` tries another
`server/memory/stages/ranking.ts` with all else the same. Only then can the
comparison say what helped: when more than one stage or a stage and the model
differ, or memory's other code (`rest`), it says that it cannot tell.

The command asks the Relay on this computer (`PORT`, 3250) for the cases and
never opens its database. First each side answers an invented question. One
whose release is not kept, whose packages cannot be installed, or that is older
than the interface or the stages is named with the reason, and no case is asked
for. Packages of another lockfile are installed once, under
`~/.cache/relay/modules`, and stay until you delete them. Of their scripts only
the one that puts the agent's program in its place runs.

In `retrieval` a side gets for each case the state that memory had when the answer was made,
and looks up again what the model did, each time in the project that the
question was in then: the model can search first and find the project after.
It has only that one state. So a case is incomplete (`changed` in what it
lacks) when what a lookup could see changed before the answer, as when the reply
searched and then saved, or when nothing tells from which project it read
another. A side runs without a network, in a file system that holds only its own
files and an empty folder in memory, for which it needs `unshare` and `bwrap`
(bubblewrap) on Linux. That folder takes 64 MB, and a side that writes more
fails; today's memory writes nothing there. With a real model it takes 256 MB,
since the agent starts inside, and the side has an address that reaches only
itself.

In `manager` a side gets the state from just before the message that decided the
matter, and the user's messages from that one to the question, in the chats of
both. Each is said as long after the first as it really was, also while the
check after the reply before it is still running. Only when a reply in the same
chat is not over does the next message wait, and the report says how long. The
other questions of the case are asked at the end, 5 minutes later, each in a new
chat. The model gets the earlier chat as it was, the same on every side; a
search of the chats finds only that, and is marked. The time only counts, so
hours pass at once. The model is one of three kinds:

- `recorded` plays back what the original model did: its tool calls, what its
  check saved, and how long each took. It shows what another schedule, other
  updates or another starting project would have changed, at no cost. It cannot
  show what a model would do with other instructions, so Relay refuses sides
  that differ in the stage `extraction`, or have it with another contract than
  its own, before it makes a comparison. A side is not given the recording,
  only each call as it comes. A call that names a memory by its id means the
  one that the same save made here. What this version refuses and Relay did not
  refuse then is told (`refused` in what is not known), since a model would
  have gone on in another way. Its answers are not judged, so beside a model
  that answers no cause is named.
- A script of the made-up suite (`tests/fixtures/memory-eval/scripts.ts`)
  says how long it takes, and knows only the conversations of that suite.
- A real model, by its name in `server/provider-budget.ts`. The side's own agent
  asks it, and the time that it takes counts as it is.

A real model gets private text. So the command first says to which company, for
how many cases, and what of each, and then waits until you allow that one
comparison in Relay, with a limit in dollars: open it under **Test cases** →
**Comparisons** in the workspace menu (`POST /api/comparisons/:id/allow` with
`maxUsd`, the `stamp` of what was read and `until`, both as `GET` gave them).
Relay refuses it when what would be sent has changed since, or 20 seconds after
the reading. The permission is for the cases as they are then: one that changes
later is not sent, and the others go on. The command takes no
`--max-usd` here, since a coding agent that runs it must not decide that. Relay
sends the requests itself, over the connection that chats use, so the command
and the sides have no key. An answer is cut at 1,500 tokens, where chats allow
more. Before each request it holds back the most that this can cost, with a
token for each byte of what is sent.

The permission ends when the next request does not fit, when Relay cannot reach
the provider, when something is forgotten, when Relay starts again, when a side
sends what may not leave, and with the comparison. Once you have allowed it,
**Stop** on its screen ends the comparison (`POST /api/comparisons/:id/end`).
It also ends by itself when nothing has come from the command for 20 minutes,
as after it was killed. Either way, what still runs has no result. Nor has a
try in which the provider failed once, since the time until another answer
would count as the side's own. Relay refuses a comparison with models of two
providers. A single run can differ by chance, so then the report names no
cause: give each side `:3`.

What may leave is in `server/evaluation/outgoing.ts`: what the user is told
(`sends`), and beside it one address for each provider with each field that
Relay's agent sends there. So a side can use no tool that the provider runs
itself, no address that it would fetch and no dearer way to be served. All else
is refused. After an update of the agent run
`tests/memory-eval/real.test.ts`, in which it asks a made-up provider of each
kind. Look up a new field in the provider's own reference before you add it. A
new kind of text for the model needs its words in `sends`.

A case lacks something for this when nobody has named the message that decided
it, when its first step is not recorded, when a message had a screenshot, a page
or an app's view with it or its reply used an app, or when the bot's text has
changed. With `recorded` it also does when what the model did is not all
recorded or says something forgotten. The report counts these.

Only what a version's memory records as saved counts, with when it could be
used and when it was needed. A value that came too late is "not there yet",
also where the answer was right, and one that it put in another project is wrong.
In between, memory can also have changed from another chat, from a message
before the first whose reply or check was not over, or by your own hand. No side
gets that, which is fair to all, but the question had it. The report then says so
(`elsewhere` in what is not known).

Only verified checks that can still be used count. In `retrieval` two results are no fault of a
side, since no search could have gone right: a value that memory did not have
yet is "not there yet", and one that it had only in another project than the
question was in, or for another bot, is "out of reach". Relay finds that out
itself, and the side is told nothing of it. Whether a search of the chats finds
the message that decided the matter stands beside it. The rest of the cases is
counted by why it was left out. One kept for a first use runs only by `--case`.

In `retrieval` each check also says what it took, since a "right" does not: how
many memories the model would have had, the length of all that it was given (what came
twice counts twice), the place of the needed one
in the context and in each search, how many conflicting values came with it,
and how long memory took. These decide nothing. A conflicting value is called
the same as the needed one, or the check forbids it; an earlier value that a
search shows counts too. That need be no fault, since a general value and an exception to
it can both belong there. The time is of one run in a new process, in which the first
check of a case takes longest, so compare the same check of two sides, and
only a large difference says anything. A page of a project is not in the length.

A side is better at a check that it got right where another was wrong, too late or
had the value out of reach. Where `recorded` stands beside a model, a check that
only the model's answer was judged for makes no side better. After
`<model>:3` a side tries each case three times, and a check reads "right 2 of 3
times"; then the one that was right more often is better.

Relay keeps each comparison under its id: what each side found, saved and replied, by ids, or as
text for a value that Relay does not know, from a memory that makes its own,
which only a person can judge; what each try cost; and every judgement of it. After a change to a check, to the scorer or to what counts
as right (`rubric.ts`), a result holds no more and is in no total until `--rescore` judges
it again, which costs nothing. Only what a person said of the same check still holds. What the text
cannot settle waits for a person (`POST /api/attempts/:id/verdicts`), who sees
in `GET /api/attempts/:id/found` what was asked, what was expected and what that
side found. `GET /api/comparisons` lists them all with their totals. **Test
cases → Comparisons** opens each (`comparison_view.dart` in `flutter/lib/evaluation/`) with the
numbers that `--open` prints and the questions of its test cases, and has
**Score again** and the judging. While results wait to be judged, it shows them one
by one and does not say which version each is from. Where `recorded` stands
beside a model, the reply shows only on request, since only the model has one.

Nothing private is printed, only ids, counts and times, also when a side
fails. What a side writes never reaches the disk and goes when it ends, also
when the command is killed. A Forget ends all attempts under way, and takes the
results that used the value or say it. A deleted chat takes those that used a message of it. An older release does
neither, and the next start of this one catches up. A change to what an
attempt was given, such as Trash or another project for the question, ends it.

### Test whether an app's evidence helps

A study asks whether a model answers better with what a connected app finds,
and whether Relay's agent consults that app by itself. Its questions are
reviewed by a person and frozen before any answer exists. Then the same model
answers each question three times: without a source (A), with what the app found
(B) and with material that a person verified (C). The chat checks go to Relay's
agent in ordinary chats. A person grades all answers without seeing where each
comes from, or an AI does and a person checks a part.

A study is a folder of your own with a `study.json`, outside any Git checkout
and open to your account only (`chmod 700`). The example in
`tests/fixtures/memory-eval/handbook-study` uses an invented app:

```sh
cp -r tests/fixtures/memory-eval/handbook-study ~/handbook-study && chmod 700 ~/handbook-study
node --import tsx tests/fixtures/memory-eval/handbook.ts    # keep it running, and go on in another terminal
node --import tsx tools/memory-eval.ts --study ~/handbook-study            # what stands, and what is next
node --import tsx tools/memory-eval.ts --study ~/handbook-study confirm    # review and freeze
node --import tsx tools/memory-eval.ts --study ~/handbook-study capture    # get the app's evidence
node --import tsx tools/memory-eval.ts --study ~/handbook-study answer script-text=4 script-picture=3
node --import tsx tools/memory-eval.ts --study ~/handbook-study chats script-unasked script-named script-never
node --import tsx tools/memory-eval.ts --study ~/handbook-study grade      # judge the newest run, then again for the other
node --import tsx tools/memory-eval.ts --study ~/handbook-study report     # write report.html
```

These models are scripted, so the example is free and sends nothing. In the
chats `script-unasked` always asks the handbook, `script-named` only when the
message names it, and `script-never` never.

- **`confirm`** prints the address of a page. It shows each question with what a
  right answer says, the accepted range worked out, the source pages and the
  verified material, and each chat check. **Confirm** holds for what the page
  showed: any later change to that question or its pictures undoes it, and no
  other. **Freeze** needs everything confirmed and all verified material within
  the budget. It prints a fingerprint of questions, chat checks, source and
  pictures. Note that down outside the study before the first answer, since it
  shows any later change. From then on no step reads `study.json`, but for one
  correction: change what a right answer says there and `confirm` again. That
  freezes a second version beside the first. Answers and grades stay, only the
  corrected questions need new verdicts, and the report shows both results.
- **`capture`** asks the app each question once, in the question's own words, and
  then all again. It keeps the whole answer, and as evidence the first passages
  that fit the budget whole, with the pictures of those that have one. No
  passage is a miss, which is kept too. A question whose source revision the app
  no longer has is unavailable. When an answer, a revision or an operation
  changed in between, or the app failed, nothing is kept. Run again, `capture`
  changes nothing and says to how many questions the app gives another answer today.
- **`answer <model>=<questions> ...`** plans a run, such as `deepseek-flash=15
  gpt-6.2-sol=8 claude-sonnet-5-6=7`. The numbers must add up to all questions.
  Those with pictures go to models that take pictures, as all three here do.
  Runs and chats on older code, such as commit `ded7175`, gave `deepseek-flash` none.
  A run with a real model waits for a permission (below). Without a model,
  `answer` goes on with the newest run and asks only for what never left, or was
  turned away for the whole account (below). Nothing else is asked twice, also
  when it failed or took over five minutes.
- **`chats <model>[:times][@checkout] ...`** says every chat check to Relay's own
  agent, each in an empty Relay with Browser, Files and the app of the study, or
  without that app when the check does not allow it. With `@` and the folder of
  another version of Relay, which needs its own `npm ci`, two versions stand
  side by side. The empty Relay reaches its model, itself and that app, and no
  other address, so a web search fails there and is recorded as tried. A chat is
  stopped after ten minutes. Without a model, `chats` goes on with its newest
  run. A chat that began and did not end is "broken off", keeps its cost and is
  not asked again.
- **`grade`** shows each answer without its sources, in a random order, for a
  verdict that then stays, one run at a time and the newest first. Only when all
  have one does it show what each answer cites and was given, to judge the page,
  the conditions and the claims. Chats are graded the same way, without model or
  version.
- **`for-ai`** and **`from-ai <number>`** let an AI grade first (below).
- **`report`** writes `report.html` into the study's folder and prints counts.
  The file holds private text. The chats stand apart from the paired answers: for
  each kind of check in how many the app was consulted, and for each chat every
  call of the agent, what came back and how much of it reached the model. That
  comes from Relay's own record, not from the person. A call that failed counts
  as "only tried". A chat check may name its `sources`, as a question does. The
  report then says which checks and questions rest on the same page.

**Let an AI grade first** when a person has no time for every answer. The AI is
one that you start yourself, such as a fresh agent that knows nothing of the
study. Relay calls no model for this. In the example a script stands in for it:

```sh
node --import tsx tools/memory-eval.ts --study ~/handbook-study for-ai      # writes for-ai.json
node --import tsx tests/fixtures/memory-eval/handbook-grader.ts ~/handbook-study    # the AI, which writes from-ai.json
node --import tsx tools/memory-eval.ts --study ~/handbook-study from-ai 10  # keeps the verdicts and draws the check list
node --import tsx tools/memory-eval.ts --study ~/handbook-study for-ai      # the same again, for the sources
node --import tsx tests/fixtures/memory-eval/handbook-grader.ts ~/handbook-study
node --import tsx tools/memory-eval.ts --study ~/handbook-study from-ai
node --import tsx tools/memory-eval.ts --study ~/handbook-study grade       # a person checks the list
node --import tsx tools/memory-eval.ts --study ~/handbook-study report
```

- `for-ai.json` holds the answers of all runs that have no grade yet, as the page
  shows them to a person, and says what to write into `from-ai.json` beside it:
  for each answer a verdict and whether the AI is sure of it, and once the name
  of its model. The second time it holds what each answer cites and was given.
- `from-ai` keeps the whole file or nothing of it, and then deletes both. Each
  pass stays in `ai-grades/`, apart from a person's grades. The number says how
  many verdicts that the AI was sure of a person also checks. The code draws
  them, from a seed that the pass keeps.
- `grade` then shows the check list of all runs: those random ones and all that
  the AI was unsure of. It says neither what the AI said nor why an answer is
  there. A person's verdict counts before the AI's, and both are kept.
- The report says that an AI graded and which, how many answers a person looked
  at, how often the two agree, apart for the random and the unsure ones, and each
  difference. Judge the whole list before you read the report, which shows what
  the AI said. No person checks what the AI says of the sources, and the report
  says that too.
- After a corrected fact, or more answers, the same steps ask for those alone and
  draw a check list for them.
- The rest of the folder tells which answer is from where. Relay cannot keep an
  AI that can open files from looking, so tell it to open only `for-ai.json` and
  the pictures that it names.

**The permission for a paid run** is given on the page whose address `answer` or
`chats` prints. The page shows each company and model with its number of answers
or chats, what is sent and what is not, and the most that the run can cost. For chats it
shows the versions, every operation of the app that the agent can use, and a
guess of the cost with what it assumes, since nobody knows how many requests an
agent makes. The user types a limit
there and presses **Allow**; the command takes no `--max-usd` for a study. An
agent never presses Allow for the user, and never types the limit. **Agents:
give the user the address and wait.**

- The permission belongs to that one run. When the questions, the evidence, the
  instructions, the models or Relay's code in `server/`, `shared/` or
  `package-lock.json` change, it holds no more and a new run is needed. Changes
  there that are not committed stop a paid run. For chats the same holds for the
  code of each checkout and for what the app offers.
- The limit is for the whole run, over all restarts. Each request counts at the
  most that it can cost until its real cost is known, so one that a kill broke
  off stays counted like that. That most includes the longest answer allowed:
  64,000 tokens for DeepSeek, 8,192 for Claude and OpenAI. In a chat, a version
  of Relay from before 2026-12-30 asks DeepSeek for 8,192. When the next request
  does not fit, the run stops. The same step then asks for a higher limit and
  goes on. A chat takes many requests, and up to two chats under way break off
  when that happens.
- **Stop** on the page ends the permission. Requests under way still finish,
  since they are paid for. A chat under way then breaks off.
- A paid run does not start while `TMPDIR` points under your home folder.
- When Relay cannot reach a provider, the command stops and the permission stays.
  So it does when a provider turns a request away for the whole account, with
  401, 402, 403 or 429. The command names the company and the status. That answer
  cost nothing and is asked for again by the next `answer`. A chat is asked again
  only when none of its requests was answered. After any other error
  of a provider, such as 400 or 500, it counts as failed. OpenAI also says 429 to
  one request that is over the account's limit per minute by itself: if a run
  stops at that again and again, raise that limit.

One command at a time works on a study. It prints ids, counts and states, so put
nothing private in an id. Open the printed link in Relay or in a browser on
the PC running the command. The page listens on `127.0.0.1`. Relay on the Mac
and Android opens it as `relay.localhost` on the same port. Forms require the
origin of the page that served them. Keep the whole link private. Until the
command ends, anyone with the link and access to the PC or Relay's proxy can
read the page and act on it, including approving a paid run. Programs running
under your account can also open the study folder.

What `study.json` holds is typed and explained in `server/evaluation/study.ts`
(`StudyQuestion`, `ChatCheck`, `EvidenceSource`), and an entry with a fault is
named by its place. `source` says how to ask the app: its address, the operation
that lists its revisions, its search, its pictures and the budget. The rest of
the folder is Relay's: `reviews.json`, `frozen/`, `captured.json`, `runs/`,
`ai-grades/`, `lock` and `pictures-kept/`, where a picture is called by its hash.
A run's folder holds its plan, places, permissions and a person's grades.

## Trial of an app's questions

For phase 0 of the [assistant plan](plans/assistant/master-plan.md): what Relay
adds to what an app already says by itself, and at what cost. One command
starts an empty Relay that has one app and nothing else, asks it one question
in a new chat and records what came of it:

```sh
node --import tsx tools/app-trial.ts --app <id> --name <name> --address http://127.0.0.1:<port> --folder <folder> [--max-usd 1] "<question>"
```

Without `--max-usd` it checks the app and the folder, says what the trial has
spent, and asks nothing. With it, the question and what the app answers go to
DeepSeek, and `RELAY_DATA_DIR` must name the folder with Relay's provider pass.
`TMPDIR` must not point under your home folder.
The limit, at most $1, holds for all questions of the trial together, so use
one folder for all of them: what was spent is in its `spent.sqlite`. A request
counts at the most that it can cost until it ends, about $0.04 or $0.08 in
DeepSeek's peak hours. So does one that broke off or whose command was killed,
and the agent program repeats a request that breaks off.

The folder must exist, lie outside every Git checkout and be closed to other
accounts. Each question leaves one JSON file there, with the answer, or why
there is none (one where the app failed the last call has none), each call with
its result, the model's steps, tokens, cost and
seconds. It holds private text. The command prints counts only, and exits with
1 when there was no whole answer.

## Flutter client

The client's features are in its [README](../flutter/README.md). Flutter owns
tabs, chat and address input; system WebViews render existing apps and public
websites. The WSL backend owns all model calls and credentials.

### Temporary macOS renderer workaround

The Mac runner sets `FLTEnableImpeller` to `false` in
[`Info.plist`](../flutter/macos/Runner/Info.plist) to use Skia on Metal.
The crash in `ImageDecoderImpeller::Decode` matches a suspected race between
image decoding and rendering ([Flutter #198113](https://github.com/flutter/flutter/issues/198113)).
Skia keeps GPU acceleration but disables wide-gamut colour in Flutter views.

Once the pinned SDK includes a fix for the Metal race, remove the key in a
Mac test build. Check tab previews and chat images while scrolling, and
compare colours and animation smoothness with Skia before restoring Impeller.

### Toolchain and checks

The client uses Flutter 3.50.0 / Dart 3.14.0; dependency versions are pinned in
`pubspec.lock`. Use a Flutter SDK of that version. In `flutter/`:

```sh
flutter pub get
flutter analyze
dart format --output=none --set-exit-if-changed lib test integration_test test_driver
../tools/test-flutter
```

`tools/test-flutter` passes its arguments to `flutter test`, with paths
relative to `flutter/`: `tools/test-flutter test/relay_keys_test.dart`. On WSL,
run every Flutter test with it, whole suite or one file. It puts the run in the
systemd user slice `tests.slice`, which all test runs on the machine share: at
most 3 GB of memory together without swap, and at most half the processors,
only while nothing else wants them. A run takes five of the machine's eight
test slots of 384 MB. While fewer are free, or the machine has under 5 GB of
memory available, it waits, for up to 20 minutes. The slice's numbers, name and
lock folder are the same in every project on the machine, so change them
everywhere together. On other systems the tool only runs `flutter test`, which
works there without it too.

On WSL `flutter/test/flutter_test_config.dart` fails every test file of a bare
`flutter test`. It runs only after the first compile, so a bare run still
spends that compile outside the limits.

A healthy whole-suite run peaks near 1.8 GB, most of it the compiler's build of
the app and not the tests, so one file needs as many slots as the suite.

Each new `TextField` asks the engine for its text actions, and under
the test clock the answer arrives only when the test yields to the real event
loop (`runAsync`, or the end of the test). Until then the test keeps every
`TextField` it built, with its whole subtree, so a test that never settles
and keeps rebuilding one can grow by gigabytes and restart WSL. It is a test
effect: in a test that answers the call (a mock handler on
`SystemChannels.processText`), opening and closing New Tab or chat 30 times
keeps at most the field in use and the last focused one.
The running app gets the answer from its event loop; it was not measured
there. At the slice's memory limit Linux stops a test run, not another program.
When the suite outgrows its slots, measure its peak again before raising
`RUN_SLOTS`.

The official WebView plugin does not support Linux, so WSL tests use fake page
surfaces and separately exercise the real HTML app bridge. A Mac build needs
macOS 14 or later, full Xcode and Flutter's macOS plugin toolchain. Android
needs its SDK and a device.

`flutter/packages/webview_flutter_wkwebview` is a copy of that package's
3.27.2 release with three additions (`pubspec.yaml` overrides the package with
it): `websiteDataStoreIdentifier` on `WebKitWebViewControllerCreationParams`, a
named, persistent WebKit profile, which VPN tabs use; on macOS, a file
chooser for `<input type="file">` in `UIDelegateProxyAPIDelegate.swift`,
without which WebKit ignores the click (shown only on a visible web view); and,
on macOS, `addSubview` in `WebViewProxyAPIDelegate.swift`, which keeps
WebKit's own PDF buttons under Relay's PDF viewer. The package's bridge files
are generated: change `pigeons/web_kit.dart`, then in that folder run
`flutter pub get` and `dart run pigeon --input pigeons/web_kit.dart` (pigeon
is pinned so the output matches the committed files), and format the output with `dart format --page-width 100` and Xcode's
`swift-format`. On a package upgrade, reapply the additions, or drop the copy
if the package gains them.

`flutter/packages/webview_all_windows` is a copy of that package's 1.5.2
release with eight changes. In `windows/src/webview/resource_bridge.cc`, an
http request is answered only by a reply marked `x-relay-refused`, the ad
blocker's refusal (`windows_web_view.dart`); any other reply, or none (more
than 64 waiting, a timeout, a closed bridge, the Dart bridge's own errors
for an address it cannot read), lets the request load untouched. Without
it a Browser page that starts many loads at once, or has an address such
as `/m%FCnchen.html`, loses those loads. The same file marks a document
request `isForMainFrame` when a main-frame `NavigationStarting` (redirects
included) just named its address, which WebView2's request event cannot
tell from a frame's; the ad blocker refuses only such page loads. And
`WindowsWebViewControllerCreationParams.environment` (a
`WindowsWebViewEnvironment`) puts a web view and its popups in a WebView2
browser of its own, with its own data folder and start-up switches, which
VPN tabs use; the native side (`CreateOtherEnvironmentWebView` in
`windows/src/plugin/windows_host_api.cc`, marked `Relay:`) answers
`createEnvironmentWebView` on the package's `/browser` channel, so no pigeon
code changes. And `WindowsWebViewController.setNewTabHandler` hears the links
a person opens in a new tab (`watchWindowsNewTabs`): `windows/src/webview`
(marked `Relay:`) passes Ctrl and Shift with each click, turns a clicked
unsized new window into a `newTabRequested` event on the web view's own
channel, and shows a link's menu with only "Open link in new tab". And
`WindowsWebViewController.setHostKeyHandler` keeps the keys it lists from
the page and hands them over instead: `windows/src/webview` (marked `Relay:`)
answers WebView2's `AcceleratorKeyPressed` and sends a `hostKeyPressed`
event on press, release (with duration) or cancellation, so number shortcuts
work while a page has focus. `windows_web_view.dart` passes them to Relay’s
keyboard handlers. And
`WindowsWebViewController.isPlayingAudio` answers from WebView2's
`IsDocumentPlayingAudio` (`windowsPlayingAudio`), which hears every frame and
player, so a hidden tab playing music stays loaded. And
`WindowsWebViewController.capturePicture` gives the visible part of a page as
a JPEG up to the requested width (`windowsPageJpeg`). WebView2's
`CapturePreview` takes a JPEG at the page's current size. Scaling the live
page in DevTools can flash white. The Windows Imaging Component scales
and re-encodes the picture on the UI thread. In a Windows debug build,
`PictureJpeg` took 17–26 ms with JPEG input and 30–43 ms with PNG input
over ten captures each of a scrolling text and graphics fixture at
2560 × 1317, output 1000 pixels wide. The second JPEG pass can soften
detail, including in 2048-pixel agent snapshots. The native capture
limit of 16,777,216 physical pixels applies to the viewport before scaling,
even for a small JPEG.
And `WindowsWebViewController.readMemory` reads Relay's memory and each
initialized web view's renderer process memory in one `memory` call on the
package's `/browser` channel (`windowsReadMemory`): `windows_host_api.cc`
groups views by their owning WebView2 environment (shared and VPN), calls
`ICoreWebView2Environment13::GetProcessExtendedInfos` per environment to map
each view's `ICoreWebView2_20::FrameId` to its renderer PID, and reads each
process's private working set (`PROCESS_MEMORY_COUNTERS_EX2`, falling back to
`PrivateUsage`). On a package upgrade, reapply the changes, or drop the copy if the
package gains them.

### Run the backend

The Node.js service in `server/index.ts` uses OpenCode to run the agent
and SQLite to store records for both the Flutter app and the web page.
Use Node.js 24.x (24.9 or newer) and Bash (WSL on Windows). From the
repository root, install the dependencies and build the web page.

```sh
npm ci --ignore-scripts
npm rebuild @opencode/cli
npm run build
```

To start Relay on its own, run `npm start`. To include the Room layout
example, start the app in one terminal at the repository root.

```sh
node examples/room-layout/server.ts
```

In a second terminal at the repository root, start Relay with the example
registered.

```sh
RELAY_APPS_FILE=examples/room-layout/apps.json npm start
```

Open [Relay](http://127.0.0.1:3250), choose **Open your apps → Room layout**
and send “Show me the furniture.” In scripted mode, any question highlights
all four items. This needs no API key.

The web page is the built `dist/`. Run `npm run build` again after a change
under `web/`. The Flutter app needs no build of it.

With the backend running, run the HTML bridge check in another terminal. It
starts its own temporary Room Layout fixture:

```sh
node tests/flutter-host.smoke.mjs
```

The backend listens on 3250 (`PORT`), with its data in `RELAY_DATA_DIR`
(default `runtime/`). Default mode is scripted; set a model connection in the
page or the app. Configure direct keys or key-gate on the backend
([Use a real model](running.md#use-a-real-model)). No keys or passes go in Dart
defines. `RELAY_AD_BLOCK=off` fetches no ad
blocking lists, for a test or measurement that must not use the network.

`RELAY_APPS_FILE` optionally adds existing HTTP integrations beside the
built-in Browser and Files apps, using Relay's usual registration format. For
example:

```json
[{"id":"my-app","name":"My app","serverUrl":"http://127.0.0.1:4000","browserUrl":"http://<device-reachable-host>:4000","trustedNative":true}]
```

Each app must allow the Flutter Relay origin in its own launcher. Preserve its
existing origins when adding one. Set `trustedNative` only for an app you trust.
The backend applies changes to that file without a restart; the app picker,
App library and Bots dialog show them when they open. See
[Registration](integration.md#registration).

`RELAY_SERVERS_FILE` optionally names the app servers the App servers screen
controls; see [Manage app servers](running.md#manage-app-servers).

For remote devices, forward the port through the private tailnet and set
`RELAY_ORIGIN` to its device-reachable origin when starting the
backend, as [Open it from another device](running.md#open-it-from-another-device)
describes. The backend refuses requests that name any other address than that
origin, `127.0.0.1:3250` and `localhost:3250`. After every backend restart,
open the origin from another device or from Windows, not only on WSL's
loopback; a WSL relay fault shows only there. Give the app the same origin
once in WSL:

```sh
git config --local relay.appUrl http://<device-reachable-host>:<relay-port>
```

The Mac publisher uses `relay.appUrl` unless you supply `RELAY_URL` in the
environment. The Windows builder and the Android command below use the same
Git setting. Each app keeps its build-time address until you replace it.

When moving Relay, keep the old service and update feed reachable until
installed clients have switched. Relay accepts only one external Host.
Two TCP forwards preserve different Host headers, so use a private proxy
for the second address. For origin-form requests, validate the public Host
and any Origin before forwarding to an accepted address. Preserve WebSocket
upgrades.

Relay also serves as the Browser proxy. Only on Relay's listener, pass
`CONNECT` and absolute-form HTTP requests to the same fixed backend.
Preserve the destination and `Proxy-Authorization` so Relay can distinguish
local and VPN tabs and apply its network checks. Relay chooses and connects
to the destination. Copy tunnel traffic both ways and close the client
connection when Relay closes its end. Check both HTTP and HTTPS through
the proxy, including a local tab. Keep these proxy requests disabled on
embedded app listeners.

Check `/api/config`, the desktop WebSocket and `/flutter-updates/latest.json`
through both addresses. From each client network, download the Stable archive
and verify its size and SHA-256 against the manifest. A small response can
succeed even when tunnel packet sizes prevent a full download.

Update `relay.appUrl` and rebuild each client. The
Mac update feed follows `RELAY_URL` unless the build sets `RELAY_UPDATE_URL`
separately. Check for updates on the Mac. Install replacement builds on
Windows and Android. Open an embedded app on each before retiring the old
address.

### Checks on the Mac

On a configured Mac, run the native WebView check with
`flutter test integration_test/workflow_test.dart -d macos`. Add
`--dart-define=LIVE_AGENT=true` to exercise the backend's selected provider
too; this sends one real request and verifies browser reading and Research
presentation. A fixture deployment that explicitly registers Room uses that
example by default. The native check also exercises conversation creation,
search, Trash and restore against the Flutter deployment's records without
making a model request for those actions.

`npm run test:mac -- <name>_test.dart`, from the repository root on WSL, runs
one self-contained integration test on the Mac against real WKWebViews:
`new_pages_test.dart` (with its own loopback fixture),
`back_forward_test.dart`, which reopens a tab in the middle and at the ends of
its back-forward list, at a `#fragment` and at a form's result, and checks that
Back and Forward load the right pages and the form is not sent again,
`tab_memory_test.dart` (about three minutes), which checks each tab's memory
figure, reports what a reading costs, pictures a tab hidden for two minutes and
checks that a tab playing silent audio still counts as playing once hidden,
`video_fullscreen_test.dart`, which puts the test window into macOS fullscreen
for a few seconds, `pdf_viewer_test.dart`, which opens one arXiv paper as
a PDF and as a web page and so needs the internet on the Mac,
`browser_downloads_test.dart`, which saves blob, attachment and public
downloads to a temporary folder (internet needed) and closes a tab during one,
`browser_ad_block_test.dart`, which compiles synthetic content rule lists and
checks a blocked image, a hidden element, the count and a site turned off,
`highlight_clicks_test.dart`, `hover_redraw_test.dart`, which checks that
a redraw of the window leaves a page's hover under the still mouse,
`page_keyboard_test.dart`, which checks that a click on a page takes the
keyboard from a Relay text field and the page's own script cannot, a tab
search pick hands it to the page, and a key the page does not use reaches it
once, `report_form_clicks_test.dart`, which clicks
a made-up form in the Save report dialog, or `page_selection_test.dart`, which drags
over text in a Browser tab and in an app's tab (behind Relay's own host page
and bridge, which the tool copies from `public/`), clicks a Relay text field
and checks that the page keeps the selection and a message would carry it.
These five use real mouse events (a debug build's runner queues them, and key
presses too; a moved event also moves the pointer), so the Mac must be
awake, unlocked and left alone for about half a minute: with its lid closed,
or another app in front, the app cannot come forward and no click arrives.
Queued events never hold the mouse button down, so a PDF press always ends
at once there; by hand, drag-select and click a highlight in a PDF, click
elsewhere after dragging the PDF's scroll bar, and highlight on a few real
sites, one a single-page app; and hold a press on the menu, and on
**Highlight** in the toolbar's pill, for a second before releasing. Like the
smoothness suite below, it builds a temporary copy under its own bundle id,
`app.relay.flutterTest`, and removes the copy and the test app's data
afterwards. It refuses `workflow_test.dart`,
which uses the Flutter deployment's records.
`browser_vpn_test.dart` checks that a VPN tab's address, over https and plain
http, differs from a normal tab's; that WebRTC is gone from it, even in a
fresh frame, but not from a normal tab; that a closed page stops at once; and
that a VPN tab whose setup failed loads nothing. It needs the Mac on the
tailnet, the deployed backend and NordVPN in WSL; the tool passes
`relay.appUrl` to it as `RELAY_URL`.
`browser_local_test.dart` needs no backend: a stand-in proxy answers as the
backend's does. It checks that a typed `localhost` address in a local tab
reaches the stand-in as `relay.localhost` with the `local` login after a 407;
that a VPN tab open at the same time answers its page's `relay.localhost`
image with `vpn`, never `local`, and has no WebRTC; and that a local page's
public link opens a new tab while the page stays.

### Measure the client's performance

Run these from the repository root on WSL now and then; they have no pass or
fail. `npm run perf:ui` measures smoothness. For about three minutes a test
window shows on the Mac: leave the Mac unused, with the window visible and
Reduce Motion off. The test app has its own bundle id, `app.relay.flutterPerf`,
and the run removes its data afterwards. Scenarios: the chat panel, typing, tab
switching, the transcript pane, scrolling a 2,000-message conversation and a
streaming reply. Results go to `tmp/perf/ui-*.json` and are compared with the
last run. They cover only Flutter's part of each frame.

`npm run perf:stress` uses the same test app for about five minutes. It repeats
opening and closing ten web tabs, switching through 20 conversations and
opening the transcript pane, and reports memory growth per cycle after warm-up.
It then streams a long reply into a 10,000-message conversation with 15 tabs
open while scrolling and switching tabs, and reports smoothness and memory.
Results go to `tmp/perf/stress-*.json`.

`npm run perf:mem` reads the memory of the installed app and its WebKit
processes, adds it to `tmp/perf/mem.jsonl` and shows recent readings; run it
during a day of use to see growth. It only reads the process list and memory
figures. Memory is the physical footprint that Activity Monitor shows. WebKit
processes count for the app whose launchd domain started them, so other apps'
pages are excluded; WebKit's shared GPU and networking processes count in full.

**Show tab memory** reads all tabs in one native call every two seconds while
it is on and Relay is the active app, and the strip redraws only when a shown
figure changes. On macOS, a tab's process comes from WebKit's private
`_webProcessIdentifier` (so a WebKit update can make the figures disappear) and
memory is physical footprint; on Windows, each WebView2 environment's
`GetProcessExtendedInfos` maps a tab's main `FrameId` to its renderer PID and
memory is private working set (falling back to private commit). A memory limit
in **Tab limits** reads the same figures every ten seconds while it is set,
also while Relay is in the background. For a bug report each such check,
and each check past a limit, adds a `tab limits` event: the limits, the
pages' total and what counts against the limit, and every loaded tab with its
memory and what the check did with it (unloaded, kept, playing, on screen).
A check due while the last one still runs adds one with only `still running
ms`.

### How some features work

- VPN tabs use the HTTP proxy on the Relay backend's existing port
  (`server/browser-proxy.ts`): CONNECT tunnels, which WebKit uses for every
  load, and absolute-form plain http requests, which Chromium sends for http
  pages. Both pass one gate (local tabs, below, skip it): the NordVPN check,
  names looked up through NordVPN, then the Browser's address rule. It repeats the NordVPN check every
  2 seconds while connections are open and closes them all when a check
  fails. On the Mac, WebRTC is turned off with a private WebKit setting that
  also covers frames (popups take the opener's settings); a macOS without
  that setting does not load VPN tabs. On Windows, VPN tabs run in a WebView2
  browser of their own started with the proxy (`windowsProxiedPage`), and a
  document-start script removes WebRTC in every frame. Android's WebView has
  one proxy for the whole app. From the first VPN or local tab on, every
  web view's loads go to a proxy inside the app (`flutter/lib/pages/android_vpn.dart`).
  VPN and local tabs use separate WebView profiles. The proxy forwards
  requests with their logins (`vpn` or `local`) to the backend. Other pages
  answer `direct` and leave from the phone. The same script removes WebRTC
  in VPN tabs (`VpnTabs.kt`).
- On the Mac and Android, local tabs use the backend's proxy with the proxy login `local`,
  which skips the VPN gate and reaches only `relay.localhost`, connected as
  WSL's `localhost`. A request for that name without a login gets 407,
  because WebKit sends a profile's login only when asked; Mac VPN tabs answer
  with `vpn`, which gets the VPN gate. Each kind of tab has a WebKit profile of
  its own, so no tab sends another's login. On the Mac a local page's
  requests for other hosts carry no login, so they pass the VPN gate.
  On Android these requests carry `local` and the backend refuses them.
  Windows local tabs load the address as typed or linked, directly: WSL's
  localhost forwarding carries it into WSL. They share the normal tabs'
  profile, and cookies and `Sec-Fetch-Site` ignore the port, so pages on one
  loopback name share cookies and are `same-site` with each other, with Relay
  on `127.0.0.1:3250` too.
- The PDF viewer is the Mac's PDFKit. Relay fetches the PDF a second time for
  it, with the tab's cookies and only from the address the tab shows; a
  redirect is not followed. The viewer reads the PDF in Relay's own process,
  which is not sandboxed, where WebKit reads it in its sandboxed web process.
- Highlights are painted without changing the page's own elements.
- The agent reads a YouTube transcript with `browser.transcript` and a PDF's
  text with `browser.read`.
- The agent copies an image (desktop only) with `browser.copyImage`, by an id
  that `browser.read` lists, through `flutter/assets/page_images.js`
  (`tests/pages/page-images.test.ts` checks it in Chromium). A read lists up to 40
  loaded images drawn at least 48 px, those in view first. A copy takes the
  page's cached file; when the page's content security policy blocks that, an
  image the page may read is drawn to a PNG, and another site's image is
  fetched by the tab's cookieless fetch. The file is at most 10 MB, and a
  reply over the socket at most 24 MB.
- `AgentCues` (`agent_cues.dart`) shows the agent's work on a Browser page. It
  reads the running reply's tool records and passes `BrowserSurface.showAgent`
  a cue, which `flutter/assets/page_cue.js` draws (`tests/pages/page-cue.test.ts` checks it in Chromium). A cue lasts 3 seconds
  and is renewed each second while the reply runs, so a new document gets it
  and a page Relay lost touch with drops it. A model snapshot removes the
  cue immediately and suppresses renewals until capture finishes.
  It is drawn in the page because
  anything Flutter paints over a native page takes its mouse on macOS.
  A drawing counts by its whole rectangle, so a dialog that holds a web view
  must paint its outline under its contents, as `ReportDialog` does.
- The agent fills forms (desktop only) with `browser.form` and `browser.fill`,
  through `flutter/assets/page_forms.js` (`tests/pages/page-forms.test.ts` checks it
  in Chromium). A read lists the fields it finds a person can see, in the page
  and its open shadow roots: it draws (opacity and `opacity()` filters,
  multiplied down its ancestors, at least 0.1), is more than a dot, and its
  centre is not covered or clipped where it is or once scrolled into view and
  then to the middle of the window. A field that a box with hidden or clipped
  overflow (a slider, a later step) must scroll for is not shown. A check box
  or radio hidden behind its label counts when that label passes the same test
  and shows text or a picture of at least 12 by 12 pixels. The read keeps the
  fields in the page under a random token and returns that token with
  `notShown`, the fields that draw in the window but failed the hit test. The
  test is best effort, both ways. Every scroll it makes is put back, through
  shadow roots and frames. A fill must bring the token from the same page and
  address; the client checks it before any value enters the page
  (`fillReadForm` in `page_surface.dart`). Values go in through each element's
  own value setter with `input` (which leaves a shadow root) and `change`
  events, so React-style inputs notice; check boxes and radio buttons are
  clicked. The page then scrolls to the first filled field, moving only boxes
  a person can scroll. Relay itself presses no button or key and calls no
  submit, but a page's own handlers can; a fill reports a submit seen during
  the fill.
- Ad blocking: the backend fetches EasyList, EasyPrivacy and uBlock filters from
  their pinned HTTPS addresses (`server/ad-block.ts`), with the files a
  list pulls in by `!#include` from its own folder, when a copy is missing
  or over four days old, checked hourly; a failed, redirected, oversized
  (over 10 MB with its included files) or non-list download keeps the last
  copy in `<data>/ad-block/`. Making the rules from the three lists takes about
  0.7 s of the event loop, at start and when a list changes.
  `server/filter-lists.ts` keeps only request rules, their exceptions,
  page rules (`$document` and `$popup`) and element hiding with plain CSS
  selectors, and drops scriptlets, regular expressions, redirects and every
  other option; `server/webkit-rules.ts` writes the Mac's WKContentRuleList
  JSON. The service serves three bodies of one version: `rules` (Windows'
  request and hiding rules), `webkit` (the Mac's) and `pages`, the page
  rules both desktop platforms match in Dart (`PageRules` in
  `flutter/lib/pages/rule_set.dart`): the Mac before each main-frame load
  through the navigation delegate, Windows through the request delegate,
  which answers a refused page load "204 No Content" so the page before
  stays. A tab a page opened is judged by its opener's address and by
  popup rules for its first 10 seconds, and closes when a rule refuses its
  page. For 3 seconds after a page opens a tab in front, its own tab cannot
  load another site (a tab-under), whatever the rules. Clients fetch the
  rules at start and hourly, and every ten minutes until a first check
  succeeds. On the Mac WebKit compiles them into the app's own content rule
  store (removed with the test app's data after a Mac test run) and reports
  each blocked load through a private navigation-delegate call; lists
  WebKit refuses leave the previous lists in place, and that version is
  not fetched again. Both platforms keep the
  page rules (and Windows its request rules) in `ad-block-<body>.json` in
  the app's support folder for the next start. On Windows
  `flutter/lib/pages/rule_set.dart` decides each request through the WebView2
  package's request delegate, and `flutter/assets/page_ad_hiding.js` hides
  elements (`tests/pages/page-ad-hiding.test.ts` checks it in Chromium). The
  sites turned off are kept per device in the app's settings.
- The toolbar's search box, with its open tabs, visited pages, Alt keys and
  Ctrl+L, and highlights are not yet checked on Windows.

## Publish the Flutter app

`Relay Flutter.app` uses the private `/flutter-updates/` release channel. The
app checks the feed at startup, every minute and when its window comes to the
front, and downloads a new build in the background. A check that finds the
same feed entry as the last one does nothing more; a download that failed is
tried again after an hour, or at once with Refresh. The package is checked
against the release hash, bundle signature, identity and version before
replacement. The previous app is kept only until the new version starts; that
version then removes it, with older launch receipts on the Mac. Downloads are
removed once a check finds the installed build current. Every published Stable
package stays in the served release directory on WSL for recovery. The app
uses ad-hoc signing outside the App Store. It is not sandboxed so it can
replace its own bundle; WebKit still owns web-content processes.

Updates download only changed files. Publishing stores each file of the app
once in the release directory's `files/` folder, compressed and named by the
SHA-256 of its content, with a list of the build's files, symlinks and
executable flags that the manifest's `fileList` names. The app reuses its own
unchanged files and downloads the rest, usually the compiled Dart code and the
app binary: about 7 MB instead of the 20 MB ZIP. Finished files are kept if the
connection drops. Install builds the app beside the current one from these
files, checking each against the list, then runs the same signature and
identity checks. A release without a list, or an app with an older updater,
uses the ZIP. Publishing and worktree removal delete stored files that neither
`latest.json` nor a listed test build uses; ZIPs are not touched.

Set the served release directory once in WSL. Linked worktrees share this Git
setting.

```sh
git config --local relay.flutterReleases /absolute/path/to/relay-data/releases
```

Publishing needs an SSH wrapper. Configure it once in WSL:

```sh
git config --local relay.macSSH /absolute/path/to/ssh-mac
```

The SSH wrapper runs a supplied command on the build Mac and passes
stdin/stdout through. The build Mac needs the Flutter SDK at the path
`tools/publish-flutter` uses.

### Stable

Publish Stable from a checkout whose Flutter changes are committed, after
increasing `pubspec.yaml`'s version:

```sh
tools/publish-flutter --stable
```

The command builds on the Mac in a temporary folder and removes it, so no build
tree stays there. It records the commit in `latest.json` and removes from
Updates the test builds that Stable contains: those built from a clean tree at
a commit in Stable's history. The initial updater-enabled package must be
installed once manually. Later downloads use the private Tailscale service and
never require model credentials on the Mac.

### Publish a worktree test build

From a worktree on a branch, containing the preview-capable updater, run:

```sh
tools/publish-flutter search-input
```

Choose a short, distinct name for each experiment. Reuse it to publish the
next iteration. The command builds the current Flutter source on the Mac,
including local edits, and records the branch, commit, dirty flag and build
time. Each name has its own entry. The ZIP is addressed by SHA-256, so a
download keeps the exact build selected. Previews can use the same app version
as each other and Stable.

**Workspace → Updates** shows when the installed app and each test build were
built, such as "24 min ago, 2026-11-23 14:05"; a build with no recorded time
shows none. Choose a test build, then **Install and restart**. From a preview,
**Stable** switches back even at the same or a lower version. Background checks
follow the installed build's feed. Drafts and tabs go through the usual restart
flow.

From another Relay checkout, run `tools/remove-worktree <path>` to retire a
feature worktree. After Git removes it, its branch's listed previews disappear
from Updates and their unshared ZIPs are deleted. Older unlisted ZIPs stay on
disk. Merging alone keeps previews available until Stable contains them. If a
build started with the older publisher, let it finish before removing its
worktree.

Client-only previews use the usual backend. For a server change, run its test
backend with separate data and set `RELAY_URL` when publishing. To keep
updates on the usual backend, also set `RELAY_UPDATE_URL` to its origin.
Worktrees based on an older client must bring in the picker before
publishing so their users can return to Stable.

See the [Flutter plan](plans/flutter/master-plan.md) for WebView limits,
native verification and deferred platform work.

## Windows test build

Desktop only. On Windows, `flutter/lib/pages/windows_web_view.dart` puts WebView2
(through `webview_all_windows`) behind the same `webview_flutter` interface, so
the rest of the client is unchanged. The [Windows record](plans/flutter/windows.md)
lists the Mac-only features that are off there.

The build PC needs Flutter 3.50.0 for Windows, Visual Studio 2022 with
**Desktop development with C++**, the WebView2 runtime and Windows
**Developer Mode**, which Flutter needs for plugin symlinks. Configure once in
WSL:

```sh
git config --local relay.windowsFlutter 'C:\path\to\flutter'
git config --local relay.windowsApp 'C:\path\to\Relay Flutter'
```

Then run `tools/build-windows`. It builds in a temporary folder on the Windows
drive with the same `relay.appUrl` as Mac builds, replaces the program in
`relay.windowsApp` and removes the temporary folder. Settings and website data
(sign-ins, cookies, cache, shared by app pages and Browser tabs) stay in
`%APPDATA%\Relay\Relay Flutter`. Close the app before rebuilding.

`integration_test/windows_web_view_test.dart` checks the address rule as app
pages check it before a load and Browser pages once a page starts, that
redirects and form posts reach the site whole, that a page not given
downloads saves nothing and that a Browser page saves each download under a
new name, against a real WebView2 with a loopback fixture and temporary data
and download folders. Run
it with `flutter test integration_test/windows_web_view_test.dart -d windows`
from a copy of `flutter/` on the Windows drive.
`integration_test/windows_vpn_test.dart`, run the same way, checks VPN tabs
against a loopback stand-in for the backend's proxy: pages, a loopback image
and the site icon reach only the proxy, a clicked new-tab link gets a VPN
tab whose page also reaches only the proxy, WebRTC is gone (also in a fresh
frame), a refused plain http page (an empty 503 from the proxy) and a closed
proxy give the VPN message, and a tab naming another proxy
loads nothing. It needs no Relay server or NordVPN.
`integration_test/windows_local_test.dart`, run the same way, checks that a
local tab loads a loopback fixture by exactly the address given, also where the
fixture accepts only its own Host; that redirects and links between `localhost`
and `127.0.0.1` stay in the tab; that a normal tab refuses the same addresses;
and that the local page's public link opens a new tab. It needs no Relay server.
`integration_test/back_forward_test.dart`, run the same way, checks the same
on Windows as on the Mac (above).
`integration_test/windows_page_picture_test.dart`, run the same way, checks
that WebView2 gives a tab's picture, a JPEG of the visible part of the page
at most 1000 pixels wide, on screen, hidden, and hidden just after it was
asked for. It also checks the live texture during capture while scrolling and
two overlapping requests at different widths. It prints each picture's size
and time.
`integration_test/windows_tab_memory_test.dart`, run the same way, checks
in-app tab memory readings for an empty list, distinct normal tabs (light vs
200 MB heavy), a VPN tab in a second WebView2 environment read in the same
call, and disposed-tab omission, and prints each reading's cost and figures.
`integration_test/browser_ad_block_test.dart`, run the same way, checks ad
blocking with synthetic rules: a blocked image with 200 others loading at
once, a hidden element, the count and a site turned off.
`integration_test/windows_new_tabs_test.dart`, run the same way, checks that
a clicked new-tab link opens a shown tab, a middle-clicked one a tab behind,
and that a sized window still loads in the same view; Ctrl-click and the link
menu need a person's own input.
`integration_test/windows_tab_sound_test.dart`, run the same way, checks
that WebView2 hears a faint tone from a player kept outside the page, on
screen and hidden, and silence once it pauses.
`integration_test/windows_fullscreen_test.dart`, run the same way, checks a
page's fullscreen in a pane and on the whole screen, and F11 full screen. It
covers the screen for a few seconds and presses real Escape and F11 keys, so
leave the test window in front.
`integration_test/windows_page_keys_test.dart`, run the same way, checks that
Relay's own keys reach Relay while a page has the keyboard, never the page,
and that a page showing something fullscreen keeps them. It presses real
keys, so leave the test window in front.
`integration_test/page_selection_test.dart` checks the same on Windows as on
the Mac (above). Copy `public/flutter-host.html` and `public/app-bridge.js`
beside the copy of `flutter/` and add
`--dart-define=RELAY_PUBLIC=<that copy's public folder>`.

## Android test build

A first phone build of the same client; the [Android record](plans/flutter/android.md)
lists what is off and what is unverified. Desktop-only features stay off, as
their code checks for macOS or Windows.

The build runs on WSL. It needs `unzip`, a JDK 21 and the Android SDK's
command-line tools with `platform-tools`, `platforms;android-36` and
`build-tools;36.0.0` (Gradle fetches the NDK and other parts it needs). Point
Flutter at them once, and `flutter doctor` then shows the Android toolchain:

```sh
flutter config --android-sdk <sdk folder> --jdk-dir <jdk folder>
```

Build in `flutter/` of a worktree, under caps like the tests, with the same
`relay.appUrl` as Mac builds:

```sh
systemd-run --user --scope -p MemoryMax=6G -p MemorySwapMax=0 \
  -p CPUQuota=400% -p CPUWeight=20 \
  flutter build apk --release --target-platform android-arm64 \
  --dart-define=RELAY_URL="$(git config relay.appUrl)"
```

Gradle and the Dart compiler run at the same time: a build that reused
Gradle's caches peaked at 3.4 GB, and the first build on this PC, which
also downloaded, went past a 4 GB cap and was killed, so check that the
services' slice has 6 GB free. A killed build still ended with exit status
0; only the `✓ Built` line shows success. Run no Flutter tests in the same
worktree meanwhile: they rewrite the plugin list that the build reads. `android/gradle.properties`
holds Gradle to a 2 GB heap and leaves no Gradle or Kotlin process running
after the build. The APK is
`build/app/outputs/flutter-apk/app-release.apk`, for 64-bit ARM phones,
signed with this PC's debug key (`~/.android/debug.keystore`): a phone
installs a new build over the old one only when the key is the same. The
phone needs Tailscale to reach the backend. Send the APK to it with Taildrop
from Windows (`tailscale file cp <apk> <phone name>:`), then open it on the
phone to install.

To find out whether a drawing fault comes from the native layers
([Pages as native layers](plans/flutter/android.md#pages)), add
`--no-enable-hcpp` to the same `flutter build apk` command. The flag
overrides the manifest for that build only; Flutter's own documentation still
says that `flutter build` has no such flag. The log does not name it, so check
that `EnableHcpp` is `false` in
`aapt2 dump xmltree <apk> --file AndroidManifest.xml`. The APK
has the same name, version and key, so it installs over the usual one and
keeps its data, and the usual one installs over it. A report saved from it
has `nativeLayers: false`. It differs in three ways:

- Each page is drawn into a texture that Flutter copies into its frame, so
  scrolling is less smooth, as before 2026-12-02.
- Flutter shows its own drawing through the usual Vulkan swapchain instead of
  Android's surface transactions. A blink that goes away therefore names
  Hybrid Composition++ as a whole, not the web views alone.
- A recording has no **page hidden** notes.

The Save report dialog still covers the window, which it then does not need.
