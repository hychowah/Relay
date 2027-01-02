# Relay prototype master plan
Status: active

## Purpose

Build a personal, general agent workspace similar in experience to the user's
Grok bot, with visual app surfaces the agent can show and control. A small
integration contract connects independent apps, reaching beyond backtesting,
stock research and humanoid research.

The rules below are the user's decisions, from 2026-11-15 on. A saved
requirement does not by itself authorize accessing credentials, restarting or
changing another service, broadening tailnet access or deploying changes.

## Agreed requirements

Other documents cite these numbers, so a rule keeps its number when it
changes. A row states the rule; the linked document holds the detail, so a new
behavior is described there and gets a row only when it is a new rule.

| ID | Required behavior |
| --- | --- |
| R01 | Flutter is the main client and owns new client features: the MacBook leads, and Windows and Android have test builds ([Windows](../flutter/windows.md), [Android](../flutter/android.md)); rows marked "Android later" are not on the phone yet. Maintain chat and app opening in the React browser fallback. Desktop chat is adjustable on the right, initially 30% wide; on a phone chat overlays the app. |
| R02 | Connect apps the user develops. Each owns its screens, can use its own framework, and remains independently usable. Relay core has no app-specific cases, and a manual control and an agent request for the same task use the same app operation: [integration contract](../../integration.md). |
| R03 | Register an app by configured address and integration information. Apps can run on the same machine or reachable remote hosts. A disconnected or incompatible app does not break the conversation or other apps; what is unavailable is reported. |
| R04 | A conversation can span apps and remain open when the user switches apps. An answer that draws on several apps keeps each source's identity; the desktop can show the apps' views side by side, and the phone layout gives equivalent access. |
| R05 | Include an API-key-based agent with configurable provider and model connections (Claude, OpenAI, DeepSeek). Keys stay in key-gate (the default) or private backend files, outside Git and the agent; never request keys in chat or print them. |
| R06 | Provide a proper harness: tool execution, context management, persistent conversations, searchable logs, and recovery of recorded state. OpenCode, unforked, supplies the model/tool loop and compaction; reopen its [runtime decision](phases/phase-01/decisions/0001-agent-runtime.md) only for a demonstrated need. Compaction keeps the recorded original. Logs hold model usage and timing, never secrets. Records survive restarts in explicit storage, with documented backup, export and recovery ([Keep your data](../../running.md#keep-your-data)); user records are never engineering scratch. |
| R07 | Automatically provide the active app, document/result identity, filters, and selected content as question context, captured from the originating device and tab with the request. Retrieve further content when needed. With context included, a vision model can [inspect the active pane](../../../flutter/README.md#ask-about-what-you-see) on demand in Flutter. |
| R08 | Read/search app information and open or adjust app views. Navigation applies only to the device that initiated the request. A view command reports success or failure: a requested navigation alone is not success, and one made stale by the user changing views is handled, not applied to an unrelated selection. |
| R09 | Share personal preferences across projects and maintain separate project memory. Each message has one project or none: the one the user chose for its conversation, or else the one Relay picks from the user's projects, which its reply shows and the user can correct. It sees its project's memories, its bot's and the shared ones, and the narrowest value applies; another project's it only reads, and only when the user names that project. When Relay cannot tell the project of a decision, it asks and saves nothing. The user writes each project's page and the agent suggests changes ([Projects](../../../flutter/README.md#projects)). Automatically remember useful preferences and decisions. Changing app facts are refreshed from the app, not kept as permanent truth. |
| R10 | Provide in-app memory inspection (item, scope, source conversation, updates), editing and deletion, plus access to conversations and logs: messages, supplied app context, tool requests and results, references and outputs. Support explicit remember/forget requests; a forgotten item is never silently re-created from the same old conversation. The user's newest statement wins, over a hand edit or a forget too. An inferred rewrite of a user decision waits for review, editing and approval in chat. Relay records the proposal and the user's decision. Each value keeps the user's words and when they said them, and Undo brings the value before it back. Memory becomes a part of Relay that can be replaced, and an answer marked wrong becomes a private test: [memory plan](../memory/master-plan.md). |
| R11 | Let apps provide instructions and reusable skills. Start with one main agent; helper agents are a later capability. |
| R12 | Continue work while the browser is closed or disconnected, provided the host remains running. Reconnecting exposes progress and results. After a host crash, show completed or interrupted status accurately; commands are not replayed automatically. |
| R13 | Support optional file access, web access, and terminal capabilities configured per project. |
| R14 | Show existing app views and generate new tables, charts, documents, or interactive views. Save generated outputs, with their inputs and source references, for reopening. Generated code runs in the restricted executor (R16), and generated interactive HTML in a restricted preview with no inherited app credentials. |
| R15 | Relay runs on WSL, today as a host service; the Compose deployment is unverified, and Docker is needed only for the command executor (R16). Use the user's existing Tailscale connection for other devices. |
| R16 | Separate agent command execution from service credentials and persistent records. Limit shared files, network access, and resources. Agent-generated commands run apart from the service, with selected inputs and a dedicated output area: no broad home or Windows mounts, no provider credentials, no unrestricted Docker socket, and no mounts or runtime flags the agent chooses. Enabled tools run non-root with resource limits, explicit file access and restricted network paths. App API permissions are enforced outside model instructions. Containers share a kernel, so isolation is not absolute; command isolation stays distinct from preview isolation. |
| R17 | Start, stop and watch local app servers from Relay, with the host's service manager keeping them running. See the [app servers plan](../app-servers/master-plan.md). |
| R18 | Preserve an extension path for running backtests and other app actions later, as work operations with observable status and cancellation. Initial integration emphasizes reading, navigation, and visualization. |
| R19 | Provide normal chat and reusable bots with individual objectives, scope, allowed apps and memory. Share personal preferences; keep bot knowledge separate. Forward a chosen conversation with a handoff and recoverable source messages; forwarding grants only the messages present when forwarded, and each only to a message of its own project, or to any if it is in none. Relay enforces scopes and the model selects useful notes. Bots do not replace projects. |
| R20 | Show meaningful app actions while the agent works: search/results, selected evidence and the final focused view with field highlights. Show the steps that matter, not every background read. Progress reflects actual operations. Keep chat expandable and Stop available; preserve direct manual app use. Answers keep qualifications and unknowns visible: a capped search does not prove an exhaustive count. |
| R21 | Each Mac, Windows and Android Browser tab can route through WSL's NordVPN. See the [Browser VPN plan](../browser-vpn/master-plan.md). |
| R22 | Read-only shared folders, form filling: [decision 0003](phases/phase-01/decisions/0003-shared-folders-and-form-filling.md). |
| R23 | Tab search finds this device's open tabs by title, address and page text as the user types, despite a typo, and by meaning across languages on the backend's GPU ([model decision](phases/phase-02/decisions/0001-tab-search-model.md)). Meaning search is on by default; **Search tabs by meaning** turns it off for every device. VPN tabs and pages with a password field never send their text. The search box replaces the Browser's address field and also lists unopened apps and visited pages; picks stay on the device. Keys and details: [Tab search](../../../flutter/README.md#tab-search), [Browser](../../../flutter/README.md#browser). |
| R24 | Ctrl+0–9 (Cmd+0–9 on the Mac) assigns a free number to the shown desktop tab or split. Another tab's number shows or reopens it on key-down. Binding changes require the tab to be selected before key-down. A tab shows its one number and lock. Bindings stay on the device across restarts. Clearing and locking: [Number shortcuts](../../../flutter/README.md#number-shortcuts). |
| R25 | Mac, Windows and Android: the user opens the backend computer's localhost pages in a local Browser tab, on Windows at the link's own address, else as `relay.localhost`. Public pages' links stay refused; the agent may read a local tab but not open or move one. Any tailnet device can reach them. Details: [Browser](../../../flutter/README.md#browser). |
| R26 | Mac and Windows: the agent copies image files from the shown Browser tab into the chat unasked, never from pages with password fields. It passes images to apps by [relayFile](../../integration.md#images-in-arguments). Android later. |
| R27 | Stored data deletes conversations at once, with their screenshots, copied images and agent session, when their last message is older than N days or they fall past the newest N. Both limits start off and confirm before deleting. Pinned conversations are kept, listed first and not counted. Those that a test case needs are kept too. |
| R28 | Mac and Windows: a chat or app link to a shared file opens it [beside the opener](../../integration.md#shared-file-address): PDFs and pictures as they are, text as plain text. Android later. |
| R29 | Chat replies sound like a calm colleague by default, and each bot can set its own voice: [chat voice plan](../chat-voice/master-plan.md). |

A project groups conversations, memory and a page, and later outputs and links
to app resources; a project may use several apps, and an app several
projects. Project data and conversations are shared across devices; tabs and
layouts stay device-specific. The conversation last opened on any device
opens on each device when it starts or returns to the front; opening chat on
one idle for an hour starts a new one ([Chat](../../../flutter/README.md#chat)).
A device can open a copy of another's last saved tabs.

## Not built yet

- The command executor (R16). No file-writing, terminal or code tool is
  enabled before it exists and is checked: commands cannot read unshared
  files or service secrets, control the container runtime or pass the
  configured network limits, and generated previews stay isolated.
- Generated outputs (R14) and per-project file, web and terminal tools (R13).
- Helper agents (R11) and app work operations (R18).
- Only on demonstrated demand: a vector service, semantic retrieval of
  memory, background consolidation and automatic continuation after a crash.
- Outside the prototype: new backtest execution, live app-data editing,
  scheduling, public sharing and a third-party marketplace.

## Records and approvals

Evidence and limits from the first work are in the
[phase 01](phases/phase-01/README.md) and [phase 02](phases/phase-02/README.md)
records; the [client platform decision](phases/phase-01/decisions/0002-client-platform.md)
holds platform evidence, and the [Flutter plan](../flutter/master-plan.md)
client status.

Confirm permitted spend before a live benchmark. Only R29's Claude tone
checks are approved. Without credentials, continue source and fixture checks
and report the gap.

## Next

Open items only.

- Mac: vision-model PNG feedback.
- Mac, Windows and Android: verify agent screen images of Room and a Browser page on device.
- Mac, Windows, Android: the
  [agent's pointer](../../../flutter/README.md#seeing-the-agent-work) on a page
  during a real reply; clicks or taps, hover and selection under it.
- Mac: tab search (R23) with a Japanese input method query, a cross-language
  find, a typo, Cmd+Shift+F's dialog and full-screen guards.
- Mac: **Search tabs by meaning** turns off and on, and shows on the
  workspace menu's first open.
- Mac: tab number keys (R24).
- Mac, Windows: Cmd+` and Ctrl+` on a page show the previous tab.
- Mac: Browser hover during a streamed reply; real Terra effort and reply
  style; the Remembered line and its Undo; earlier and planned
  values in the Memory dialog; review, approve and dismiss memory rewrites; **This was wrong**.
- Mac, Windows, Android: a project's button, when Relay chose and when the user
  did, a reply's project and its correction, and a project's screen, page and
  suggestion card (R09).
- Mac: Spotify and YouTube video load after a restart or new build.
- Mac: bug recordings omit keys typed in password fields.
- Mac, Windows, Android: **Report a bug you just saw** saves the last two
  minutes, with the page's last notes and no typed text; whether the page
  pictures taken all the time cause a visible hitch.
- Flutter: save and reopen a Room recording on a device; verify its
  [sub-app activity](../../integration.md#bug-recordings) in Reports.
- Mac: client checks in the [Flutter plan's Next](../flutter/master-plan.md#next).
- Mac, Windows and Android: trial local tabs (R25). On Android open a link in
  Coding sessions, submit a test form and check local, ordinary and VPN tabs together.
- Mac, Windows: trial image copies (R26) and shared-file links (R28).
- Mac: set both conversation limits, confirm a deletion, pin and unpin (R27).
- Mac, Stable 0.0.29: Browser link after sleep, app tab whose view
  fails, chat selection while scrolling.
- Mac, Stable 0.0.29: a bug recording shows a 304 poll, kept once,
  for an unchanged chat.
- Android: long-press copy menu on a reply; poll banner hides.
- Windows: public pages in normal tabs can fetch this PC's loopback; refusing
  that is the user's choice.
- Windows, Android: VPN tab checks (R21), in the
  [Browser VPN plan](../browser-vpn/master-plan.md#next).
- Memory as a subsystem, and private tests: the
  [memory plan's Next](../memory/master-plan.md#next).
- Coding sessions: its [plan's Next](../coding-sessions/master-plan.md#next).
- One assistant in Relay: its [plan's Next](../assistant/master-plan.md#next).
- Android's back gesture inside connected apps: the
  [plan's Next](../app-back/master-plan.md#next).
- Defer read/write effects to the first write, access scopes to R13's
  per-project tools, versioned migrations until one needs them, and network
  policy injection to the Docker executor.
  Revisit acknowledgements if bridge ownership changes, and run lifecycles as
  needed.

1. Verify a sourced two-app question on the user's saved records from the Mac
   ([Phase 02 evidence](phases/phase-02/README.md)).
2. With the configured real provider, evaluate sourced Research Web answers
   (its page checked apart from answer quality), memory correction and
   forgetting, retrieval of old details after compaction, web search when
   unsure and its follow-up questions.
3. Establish the Compose executor boundary before enabling any file-writing,
   terminal or code tool.
4. Android: see the [test build's Next](../flutter/android.md#next).
5. Have Analysis Web and Backtest Web serve the Relay protocol from their own
   projects, then retire the adapter project.
6. Restore the records from a backup copy
   ([Keep your data](../../running.md#keep-your-data)); never tried.
