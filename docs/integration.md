# App integration

Relay connects independently hosted apps through a configured HTTP origin.
Flutter displays the app in an iframe inside a system WebView. The React
browser fallback displays the app in an iframe. Apps own data, routes, semantic
targets and animation. Relay owns chat, execution records, device-scoped
presentation and cancellation. It does not install executable app code into the
agent harness. App processes are not part of the protocol; the host's service
manager can run them, controlled from the optional
[servers file](running.md#manage-app-servers).

## Registration

`RELAY_APPS_FILE` contains an array of `{id,name,serverUrl,browserUrl?,trustedNative?,reportHandler?}`. Addresses
are HTTP(S) origins. `serverUrl` is reachable from the service; `browserUrl`
defaults to it and must be reachable from the browser. App and Relay origins must
differ. Each app permits its configured Relay parent origins.

The service reads the file again whenever it needs the app list, so added,
changed and removed entries apply without a restart, including the app list
the agent sees on its next step. Unchanged entries keep running. If the file
cannot be read or has an invalid entry, the previous list stays in use and the
service log says why. A tab already open on an app whose entry changes keeps
its old view until the tab is reopened. Flutter refreshes its app list when the app picker, App
library or Bots dialog opens; open tabs stay. The browser page reads apps when
it loads.

The service reads an app's manifest each time it uses the app, so a redeployed
app needs no Relay restart: its new instructions and operations reach the
agent at its next `app_discover`, and a changed name or description shows in
the app list after the app's next use.

An app that is down when it is registered is treated as v2 and works when next
opened or used. A v1-only app, and its Library control, appear once its
manifest has loaded and the client next reads the app list.

Native apps use an iframe sandbox by default. An operator can set
`trustedNative: true` for their trusted app to omit that sandbox and retain native
browser features such as embedded PDF viewing. This gives the app ordinary
cross-origin iframe privileges, including forms, downloads and user-initiated
top-level navigation; use it only for trusted registrations. The separate-origin
requirement still applies. App manifests and agent calls cannot enable this flag.
Generated content does not inherit this trust. The default sandbox also ignores
page dialogs (`confirm()` answers false at once) and blocks form submission, so
an app that needs either must be registered as trusted
(`tests/app-frame-dialogs.test.ts`).

The [room-layout example](../examples/room-layout/README.md) is a complete v2 app
without document APIs. Research Web implements v2 plus its existing v1 evidence
interface. Adding either requires registration, with no app-specific Relay core
branch. Running v1 installations remain supported until refreshed.

## HTTP protocol v2

`GET /_relay/manifest` returns:

```json
{
  "version": 2,
  "id": "room-layout",
  "name": "Room layout",
  "description": "Inspect a studio's furniture and zones.",
  "instructions": "Use layout.inspect, then present the view of its link.",
  "view": { "path": "/_relay/view" },
  "icon": { "path": "/icon.png" }
}
```

Names/descriptions identify available apps. `app_discover(appId)` loads that app's
instructions and `GET /_relay/operations`; other apps' detailed schemas are not
injected into the model context. Discovery returns:

```json
{
  "operations": [{
    "name": "layout.inspect",
    "description": "Inspect a room zone.",
    "inputSchema": {
      "type": "object",
      "properties": { "zone": { "type": "string", "enum": ["all", "work", "rest"], "default": "all" } },
      "additionalProperties": false
    }
  }]
}
```

`app_call(appId, operation, arguments)` sends `POST /_relay/call` with
`{operation,arguments}`. The response is `application/x-ndjson`: optional progress
events and exactly one terminal result or error, followed by response completion.

```jsonl
{"type":"progress","message":"Inspecting the work zone"}
{"type":"result","result":{"data":{"zone":"work","count":2},"links":[{"id":"work","view":{"viewId":"room","state":{"zone":"work"},"targetIds":["desk","lamp"]}}]}}
```

An app error uses `{type:"error",message}`. Results are
`{data:JSON,sources?:Source[],links?:{id,view}[],image?:{mimeType:"image/png",base64:string}}`.
`data` belongs to the app. An optional inline PNG may be up to 2 MiB and
2048 pixels per side. Relay sends it as image content to providers that accept
images and includes its MIME type in the Relay tool record. The agent session
can retain the attachment in its own history. Text-only providers receive the
JSON data and a message about the attachment. A presentation intent in a
result, in `data` or as the `view` of a link, never navigates by itself.
The agent chooses meaningful steps through `app_present`. Sources use the
revision-pinned evidence identity; apps publishing these citations also provide
the optional v1 read/view interface to reopen them. Tool records retain operation
data and source references.

`links` name places in the app that an answer can link to. A link opens as the
app is when it is pressed; Relay keeps no copy of it, so the app may have
changed or lost the item since. Each is `{id,view}`, as in the result above:

- `id` names the item within its app, the same in every result: 1 to 200 of
  `A-Z a-z 0-9 : . _ ~ -`. Use the id that the item has in `data`.
- `view` is an intent of `viewId`, `state` and `targetIds`, as the app's own
  `present` takes it. Relay drops any other field. The agent can present it
  too, so an item with a link does not repeat its view in `data`.
- The model reads both, so put no path, address or secret in them.

Relay adds `appId` and `href`, which is `#<appId>/<id>` with the app's id
URI-encoded, and refuses the whole result when a link has another form. The
agent cites an item with a Markdown link to its `href`. A press in the Flutter
client shows the view in the app's open tab, or in a new one, on that device
only. The link works in the chat whose results gave it. When the item is gone,
`present` should fail with a short sentence for the user, which Relay shows.
The React page shows the link as plain text. A result may have both `sources`,
which are evidence pinned to a revision, and `links`.

Relay checks the protocol envelope, configured identity, source origin, links
and published operation name. The app validates arguments and business rules. Bot
app access is enforced by Relay. Current implementations expose operations that
read, and one that saves a draft inside its own app for the user to act on;
discovery is not a sandbox for arbitrary third-party writes.
Provider credentials never enter app requests or browser frames.

Progress describes actual work. Stop aborts the HTTP request and cancels pending
presentation; apps should stop cooperative work on disconnect. Disconnect alone
does not establish that remote work stopped. There is no durable job scheduler or
automatic replay. Transport failures, malformed responses and app errors remain
distinct in tool results. Relay waits ten seconds for call response headers and up to
60 seconds between complete events. Apps should report progress at least once every
60 seconds while work continues.

### App icon

The optional `icon` is `{path}`: a path on the app's own server (its
registration's `serverUrl`) that serves a square PNG. The path starts with
one `/` and holds only letters, digits, `-`, `.`, `_`, `~` and `/`, with no
`.` or `..` segment, so no address, query or other host. Relay ignores any
other value, and an icon in a v1 manifest. The service fetches the file
from the app without credentials or redirects whenever a client asks for it
(`GET /api/apps/<id>/icon`), and passes on only a whole PNG of at most
256 KiB and 2048 pixels a side; clients never fetch from the app. Clients
ask for each v2 app's icon whenever they read the app list, so a new or
changed icon shows at the next read, with no client update or use of the app
first.

Use 128 × 128 pixels; Relay keeps at most 64 pixels of it and draws it 15 to
22 pixels wide, in its own colours with no tint or frame. A transparent background is
fine. Let the shape fill most of the square, with a pixel or two of margin,
so it stays readable that small. An app without an icon, or whose icon is
refused or does not decode, shows Relay's grid and works as before. While
the app cannot be reached, a client keeps the icon it last showed.

### Images in arguments

An operation can take an image from the chat. Relay gives each image it holds
in a conversation an id, `relayFile`, which the agent sees: in the result of
`browser.copyImage` and of any app call that returned an `image`, and in a
`<relay_screenshot>` tag beside the user's area screenshot. An app's result
image is kept for this but, unlike a Browser copy, is not shown in the chat.

Wherever the agent writes `{"relayFile": id}` in `app_call` arguments, Relay
replaces that object, at any depth, with the image before it calls the app:

```json
{ "name": "photo.jpg", "mimeType": "image/jpeg", "base64": "/9j/4AAQ..." }
```

`mimeType` is `image/png`, `image/jpeg`, `image/gif` or `image/webp`, and an
image is at most 10 MiB. `name` is the copied file's name, `image.png` for an
app's result image or `screenshot.png` for a screenshot. The id must come from
the same conversation. An unknown id fails the call with a message telling the
agent where ids come from, and the app is not called. Tool records keep the
arguments as the agent wrote them, with the id, not the bytes.

Describe the property as the agent writes it, with what the app receives in
its description, for example:

```json
"image": { "type": "object", "description": "An image from the chat, as {\"relayFile\": id}. The app receives {name, mimeType, base64}.",
  "properties": { "relayFile": { "type": "string" } }, "required": ["relayFile"] }
```

The app checks the image it receives as it checks any other argument.

## Native presentation

`GET /_relay/view?token=...&parentOrigin=...` opens home without reading a Report.
The app validates its permitted parent and sets `frame-ancestors`. Native frames
allow scripts and their own origin by default; trusted-native registrations omit
the sandbox so embedded PDF viewers work. Native apps own PDF markup and fallback links.

Hosted views load `${parentOrigin}/app-bridge.js`, then connect:

```js
const bridge = RelayApp.connect({
  token, parentOrigin,
  getContext: () => ({ viewId: "room", state: { zone: currentZone } }),
  // Optional: opt in to short explanations beside a rendered target.
  getExplanationTarget: intent => intent.targetIds?.length
    ? findTarget(intent.targetIds[0]) : roomElement,
  async present(intent, { signal }) {
    // Resolve after the app's route, targets and animation settle.
    return await renderRoom(intent, signal);
  }
});
// Publish manual route, filter or selection changes:
bridge.updateContext({ viewId: "room", state: { zone: "work" } });
```

An app may offer its own Ask button, for example beside selected words. Call
`bridge.ask?.()` from the user's press: Relay opens its chat with the cursor in
the message box. Nothing is sent; the user writes the question, which carries
the app's current context as any question does, so return the words as
`selection` from `getContext`. An older Relay has no `ask`.

Relay's Back, which is its two Back buttons and Android's back gesture, can go
back inside an app. Call `bridge.setBack?.(step)` whenever what is shown
changes, also from `present`: `step` is a function that goes one step back from
there, or null when there is nothing to go back to. With null, Relay's Back
buttons are off for that app, and the gesture, with no search or chat open,
leaves Relay. An app that never calls `setBack` stays so. Three rules for a
step:

- An open panel or dialog is a step of its own. Close it first, and never act
  on the screen under it.
- It may stay on the same screen, as to ask about unsaved text.
- Every step must lead towards null, or Back can never leave the app.

While a step is set, stay on pages that load the helper, or call
`setBack(null)` before you leave them. A page without it, such as a plain link
or an error page, cannot take the step back, so Back does nothing there.

The helper runs the latest step, then treats it as a press: a pending
presentation ends as stale, the explanation goes, and the current context is
sent. A step that finishes later publishes its new context itself with
`updateContext`. Relay waits for no answer. An older Relay has no `setBack`.
The Room example goes back from a zone to the whole room.

For a Flutter agent screen request the helper answers `relay.checkScreen`
with `relay.screenChecked`, echoing the request's `id` and setting `allowed`
only when the view is settled and the frame check finds no password field.
These v2 messages use the same source, origin and token checks as presentation.
Relay checks before and after taking a native picture. An inaccessible nested
frame prevents sharing, unless it is an iframe for pictures alone: `inert`, and
`sandbox` without `allow-same-origin` and `allow-forms`, set before it loads. A
missing reply also prevents sharing. Apps using the helper, including Room, need
no callback. The app never receives the picture.

`ViewIntent` is `{viewId,state?:object,targetIds?:string[],source?:Source,explanation?:string}`.
Targets are stable app-owned identifiers, not selectors or executable code.
Context adds optional `selection`; the helper owns numeric `generation`.
`getContext` reports the currently visible state, including a partial view change
if presentation fails. Failure updates context without claiming success.
The callback returns settled context without generation. It checks its abort
signal before delayed changes, verifies targets and awaits its own animation.
Respect reduced-motion preferences. Do not call `updateContext` from `present`:
that method means manual state has superseded automation.

Apps supporting explanations advertise this in discovery instructions and provide
`getExplanationTarget(intent)`, returning the first requested target's DOM element
or the current view root when no target was requested. Missing requested targets
must not fall back silently. The helper also resolves subsequent targets through
this callback to avoid covering highlighted evidence when space permits.
`explanation` is optional plain text, nonblank and at most 600 characters. It
should explain the finding with its qualifications in one or two short sentences.
The helper renders one dismissible note inside the app frame, using text content,
after native presentation settles. It positions the note near the target and
tracks scrolling/resizing. Unsupported, missing or invisible targets fail the
command; `applied` includes the note's render frames.

This is a temporary explanation, not a saved annotation. A new presentation,
manual app interaction/context change, pending-command cancellation, failure or
disposal removes it. Reading or scrolling inside the note preserves it; Escape
and its dismiss button close it. Apps with their own manual-input handlers should
ignore events inside `[data-relay-explanation]`. The intent remains in tool history;
reopening a source does not restore the note.

The shared helper checks parent window, origin and token. All messages carry
`version:2` and `token`:

| Message | Direction | Payload |
| --- | --- | --- |
| `relay.ready` | App → Relay | Initial `context` |
| `relay.context` | App → Relay | New manual `context` and generation |
| `relay.present` | Relay → app | `commandId`, `expectedGeneration`, `intent` |
| `relay.presented` | App → Relay | `commandId`, `status`, resulting `context`, optional `error` |
| `relay.cancel` | Relay → app | `commandId` |
| `relay.checkScreen` | Relay → app | `id` (one check of the current frame) |
| `relay.screenChecked` | App → Relay | `id`, `allowed` (boolean) |
| `relay.recording` | Relay → app | `recording` (boolean, see Bug recordings) |
| `relay.ask` | App → Relay | Current `context` (see Ask) |
| `relay.canGoBack` | App → Relay | `canGoBack` (boolean), sent when it changes; no after each `relay.ready` |
| `relay.goBack` | Relay → app | None; sent only while `canGoBack` is yes |
| `relay.activity` | App → Relay | `name`, `phase`, optional `target` and `code` |
| `relay.theme` | Relay → app | `theme` (see Theme) |

Only completed rendering/animation produces `applied`; other results are `stale`
or `failed`. Captured pointer/key input immediately invalidates pending work.
Subsequent app updates publish settled manual context. Disposal removes listeners
and aborts pending work. The helper coordinates requests, not app rendering.

Relay also checks originating device/tab and its own view token. An applied
acknowledgement advances the next command's token and app generation, preserving
original question context in history. A failed presentation may also return its
actual context and token so a corrected retry uses the current view; the action
stays failed. Stale/manual changes never advance that chain. Once its token
check passes, the Flutter client presents with the open page's own generation,
so a request sent without context can still present in the app already open.
Commands remain pending until acknowledged; a server result is not proof of a
visible change. A disconnected browser does not block the agent indefinitely.

### Bug recordings

In each v2 app, instrument the handler that knows what happened. Record
meaningful actions such as switching a filter, submitting a job or rendering
a result. For a synchronous action, report its outcome after applying it.
For a slow operation, report its start too, so a hang has a visible last step.
Report a failure where the app handles it, preserving its normal error behavior.

```js
bridge?.recordActivity?.('results.load', {phase: 'started'});
try {
  await loadAndRenderResults();
  bridge?.recordActivity?.('results.load', {phase: 'succeeded'});
} catch (error) {
  bridge?.recordActivity?.('results.load', {phase: 'failed', code: 'load-failed'});
  throw error;
}
```

Choose `name`, optional `target` (a control or feature), and optional `code`
(a reason for a failure) from constants defined in your app. Use 1–64 ASCII
characters, starting with a lowercase letter, followed by lowercase letters,
digits, dots, underscores or hyphens. The three phases above are the complete
set. Keep user input, resource identifiers, URLs, payloads, credentials,
exception messages and stacks out of these fields. A controlled failure such
as a rejected filter can use `code: 'unsupported-filter'`.

Relay keeps the last two minutes of activity for a bug report, so it enables
recording whenever it runs, not only while the user records. The helper sends
activity only while the Flutter host has it enabled. Optional chaining keeps
the same handler usable standalone or with an older helper. A custom v2 bridge must check parent window, origin, token and
version on `relay.recording`. Start disabled. While `recording` is true,
send each `relay.activity` immediately in the usual v2 envelope. Flutter
sends the current recording state on ready and whenever it changes. During
recording, Flutter counts notes with invalid fields or a whole message over
1,024 characters in the saved report's refused page notes. It attributes
accepted events to the hosted app and timestamps them on receipt. Activity
shares the recording's page-note limit and needs no acknowledgement. This covers
instrumented v2 views inside Flutter. Legacy saved views, the React fallback
and standalone apps do not participate.

**Check your integration.** In a synthetic fixture, start a Relay recording,
perform one successful action and trigger one known failure. Stop, save and
open the report under **Reports**. Check the app ID, action, outcome and
failure code in order, with only the expected identifiers in the expanded
rows. Repeat an action between recordings and confirm it is absent from the
next report. The [Room example](../examples/room-layout/index.html) shows a
zone selection and a rejected presentation target.

### Theme

The Mac client sends `relay.theme` after `relay.ready` and on each theme change:
`theme:{mode:"light"|"dark", colors:{background, surface, raised, text, muted,
accent, onAccent, line, tint, danger}, font, monoFont}`. The helper sets
`color-scheme` and `--relay-<key>` variables (kebab case, such as
`--relay-on-accent` and `--relay-mono-font`) on the root element. Use them with
your own default, `var(--relay-text, #222)`, because other hosts send no theme.

## V1 evidence and retained views

V1 manifests have `version:1`, `capabilities:{search:true,read:true,...}` and
`view:{path:"/_relay/view",resourceId?}`. The optional resource is the readable
home. Existing `app_search`, `app_read` and `app_navigate` tools remain available:

- `GET /_relay/search?q=...` returns `{resources:Resource[]}`.
- `GET /_relay/read?resourceId=...&revision=...` returns
  `{source:Source,sections:[{id,title,text}]}`; revision is optional. An unavailable
  requested revision returns 409 rather than silently replacing evidence.
- Native views accept resource ID, revision, token and parent origin. For a v2
  app retaining this interface, saved-source opening adds `protocol=1`.

A v2 app that keeps this interface declares `capabilities.search` and/or
`capabilities.read`; Relay refuses the matching tool otherwise.

`Source` is `{appId,resourceId,revision,title,sourceUrl}`. URLs resolve against the
browser origin. Saved Reports retain exact evidence independently of whether
the live app still serves its revision. Old commands without a kind are read as
navigation commands; saved data is not migrated destructively.

The v1 bridge uses `relay.ready`, `relay.context`, `relay.navigate` and
`relay.navigation`. Navigation supplies source, command ID, section ID, optional
`highlightIds` and `viewState:{query?,filters?,language?}`. IDs come from the
published Report. Applied means those targets rendered. A null source clears
previous document context while preserving app context. `capabilities.search`
also keeps Relay's Library control for a v2 app.

An app that cannot serve the protocol itself can sit behind an external adapter
registered by address. See [Connect your own app](running.md#connect-your-own-app) for registration.

## Built-in Files app

The service registers `files`, beside Browser, for read-only access to
the folders listed in Settings (`GET`, `POST {path}` and `DELETE ?path=` on
`/api/settings/folders`, saved as `folders.json` in `RELAY_DATA_DIR`; a damaged
file shares nothing, is logged and is kept aside as
`folders.json.damaged-<time>`). A folder added again by another path is kept
once. Like App servers, these routes answer only requests whose Host is one of
Relay's own addresses, so a page rebound to Relay's address cannot use them.
Changes that carry another site's Origin are refused too. A folder must be an
existing directory given as an absolute WSL path. Its operations are
`files.list`, `files.search` (names, plus words in the first 1 MB of each text
file and in the text of each PDF, stopping at 50 matches or after 10 seconds,
with a note when it stops early) and `files.read` (pages with `nextOffset`; a
PDF gets 30 seconds). Readable files are plain text by extension and PDFs up to
20 MB. PDF text comes from `unpdf` in a worker thread, one per search or read,
ended at the deadline or on Stop, so a large PDF does not stall the service.
The worker stops a PDF after 5 million characters of text and the result says
so. Other files are listed by name only. It has no app view, so the app picker
leaves it out (`hasView: false` in `/api/config`); its files open at their
shared-file address instead. A chat with no bot can use
every registered app, Files included; a bot can use Files only when it is among
the bot's allowed apps.

The service enforces the rules, not the model instructions: a path counts only
when its real location, after symlinks, is inside a shared folder; names that
start with a dot below a shared folder are refused; and `RELAY_DATA_DIR`
(which holds the provider settings, direct keys and key-gate passes) and every folder
holding a `relay.sqlite` (another Relay's records) stay out even inside a
shared folder, and are not listed. A refused
path gets the same answer as a missing one. Nothing is written or run. Shell
and code tools still need the separate executor boundary.

### Shared-file address

`GET /files` followed by a file's absolute path, each segment
percent-encoded, shows the user that file under the same rules: PDFs and PNG,
JPEG, GIF and WebP pictures as they are, every readable text file (HTML and
scripts included) as `text/plain`, all with `nosniff`, so nothing a browser
runs is served from Relay's address. A refused or missing path answers 404,
another kind of file or a folder 415. A request from another site
(`Sec-Fetch-Site: cross-site`), or from another port of the same host
(`same-site`) unless it opens the file as a page of its own, gets 403, so such a
page cannot embed or probe the files. Browsers send these headers only to
loopback and https addresses, so at a plain http address this check does nothing.
Each answer is a plain sentence, because it shows in a tab.

A path linked in chat (`[cv.pdf](/home/you/cv.pdf)`) opens there, and an app
shown in Relay may link a file on the Relay computer as `${parentOrigin}/files`
followed by its absolute path; on the Mac and Windows Relay opens either in a
Browser tab beside the one clicked in. This is an address convention, not a
bridge message, so the bridge and the Room example need nothing for it. An
app's tab loads only Relay's host page; every other link in it opens beside it.

## Standard fit

This is **Relay protocol v2, not MCP compatibility**. Operation descriptors use
familiar MCP shapes. An isolated probe with MCP SDK 2.4.0 and MCP Apps 2.0.4 verified
discovery, structured calls, progress, cancellation and view-tool calls. MCP could
carry operations; Relay-specific visible-render, device and manual-change semantics
would still be needed. The [MCP Apps stable specification](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx)
defers external app URLs and state persistence, while Relay uses persistent,
independently hosted websites. No MCP dependency or speculative adapter is added.

Types are in [shared/types.ts](../shared/types.ts); trusted agent schemas are in
[server/agent-tools.ts](../server/agent-tools.ts). App JSON never installs
executable OpenCode plugins or grants shell/file access.

## Report forms

The operator may set `"reportHandler": true` on **one** v2 entry in the apps
file. Choose a trusted app. Its embedded form can request the report being
shown, including conversation text, keys and screenshot. An app cannot grant
itself this access through its manifest.

Flutter opens a separate instance of its registered view with `reportForm=1`.
The usual parent, origin, token and version checks apply. The form announces
`viewId: "reportForm"` on ready. The host sends `relay.report` with `appId`
(the focused app at Stop, or null) and `saved` (boolean). Only a user action
inside this form may request evidence. Ordinary tabs, agent operations and
presentation commands cannot initiate the exchange.

1. Publish `relay.context` with that view ID and `state: {requestId}` using a
   fresh random ID for the click. Keep other context notifications empty.
2. After saving, Flutter records an unconfirmed attempt and sends one
   `relay.report` with the matching `requestId`, report `id`, `category`,
   `description` and `files`. Each file has `filename`, `mimeType` and base64
   `content`. The JSON excludes attempts and requests for other reports. The
   PNG is included when available; the page pictures its events name are not. Consume only the pending response once.
3. Return `state: {requestId, outcome, intent?}` in the same context.
   `started` includes the app's ordinary reopen intent. `failed` means
   nothing started. Use `unknown` for an uncertain result. Never retry
   automatically. Report status remains independent of the result.
