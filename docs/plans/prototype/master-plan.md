# Relay prototype master plan
Status: active

## State and authority

Requirements reflect the user's prototype decisions of 2026-11-15 and client
choice of 2026-11-18. Phase 01 remains active. The user prioritized Research
Web and an early Phase 03 slice (normal chat, reusable bots, shared and
separate bot memory, forwarding); both are implemented, with evidence and
remaining limits in the [phase record](phases/phase-01/README.md).

A saved requirement does not by itself authorize accessing credentials,
restarting or changing another service, broadening tailnet access or deploying
changes.

## Purpose

Build a personal, general agent workspace similar in experience to the user's
Grok bot, with visual app surfaces the agent can show and control. A small
integration contract connects independent apps, reaching beyond backtesting,
stock research and humanoid research.

Build the smallest useful prototype, led by the MacBook's Flutter client
(R01), with recoverable user records (see Isolation and persistence).

## Agreed requirements

| ID | Required behavior |
| --- | --- |
| R01 | Flutter on the MacBook is the main client. Maintain chat and app opening in the React browser fallback on Windows. Desktop chat is adjustable on the right, initially 30% wide. Native Android is the long-term goal, with chat overlaid on the app. See the [Android](../flutter/android.md) and [Windows](../flutter/windows.md) test builds. |
| R02 | Connect apps the user develops. Each owns its screens, can use its own framework, and remains independently usable. |
| R03 | Register an app by configured address and integration information. Apps can run on the same machine or reachable remote hosts. |
| R04 | A conversation can span apps and remain open when the user switches apps. |
| R05 | Include an API-key-based agent, configurable provider/model connections, and DeepSeek as the first provider. |
| R06 | Provide a proper harness: tool execution, context management, persistent conversations, searchable logs, and recovery of recorded state. |
| R07 | Automatically provide the active app, document/result identity, filters, and selected content as question context. Retrieve further content when needed. |
| R08 | Read/search app information and open or adjust app views. Navigation applies only to the device that initiated the request. |
| R09 | Share personal preferences across projects and maintain separate project memory. Automatically remember useful preferences and decisions. |
| R10 | Provide in-app memory inspection, editing and deletion, plus conversation/log access. Support explicit remember/forget requests. |
| R11 | Let apps provide instructions and reusable skills. Start with one main agent; helper agents are a later capability. |
| R12 | Continue work while the browser is closed or disconnected, provided the host remains running. Reconnecting exposes progress and results. |
| R13 | Support optional file access, web access, and terminal capabilities configured per project. |
| R14 | Show existing app views and generate new tables, charts, documents, or interactive views. Save generated outputs for reopening. |
| R15 | Run the workspace/harness in Docker on WSL. Use the user's existing Tailscale connection for other devices. |
| R16 | Separate agent command execution from service credentials and persistent records. Limit shared files, network access, and resources. |
| R17 | Start, stop and watch local app servers from Relay, with the host's service manager keeping them running. See the [app servers plan](../app-servers/master-plan.md). |
| R18 | Preserve an extension path for running backtests and other app actions later. Initial integration emphasizes reading, navigation, and visualization. |
| R19 | Provide normal chat and reusable bots with individual objectives, scope, allowed apps and memory. Share personal preferences; keep bot knowledge separate. Forward a chosen conversation with a handoff and recoverable source messages. |
| R20 | Show meaningful app actions while the agent works: search/results, selected evidence and the final focused view with field highlights. Progress reflects actual operations. Keep chat expandable and Stop available; preserve direct manual app use. |
| R21 | Each Mac, Windows and Android Browser tab can route through WSL's NordVPN. See the [Browser VPN plan](../browser-vpn/master-plan.md). |
| R22 | Read-only shared folders, form filling: [decision 0003](phases/phase-01/decisions/0003-shared-folders-and-form-filling.md). |
| R23 | A search icon in the toolbar, Ctrl+Shift+F, or a split pane's **Show another tab here**, finds this device's open tabs by title, address and page text as the user types, despite a typo, and by meaning across languages on the backend's GPU ([model decision](phases/phase-02/decisions/0001-tab-search-model.md)). On by default; VPN tabs and pages with a password field never send their text; a field in another site's frame, or added after the page loads, is not seen. |

A proposed project groups conversations, memory, outputs and links to
relevant app resources; one project may use several apps, and one app may
serve several projects. Project data and conversations are shared across
devices; open tabs and layouts stay device-specific. The conversation last
opened on any device opens on each device when it starts or returns to the
front, and a device can open a copy of another device's last saved tabs.

## App integration expectations

An app describes its identity, integration version, address, availability and
capabilities. It supplies views and ways to open a resource or section; its
current visible context, with stable record/version references when it has
them; app-defined operations returning data and optional source references
(document search/read is optional); view commands with success/failure
results; instructions and skills loaded when relevant; and, later, work
operations with observable status and cancellation.

The host has no special cases for ticker symbols, strategies or robotics. A
manual control and an agent request performing the same task use the same app
operation. A fourth unrelated example app joins through its own integration
and registration, with no app-specific edit to Relay core; the
[integration contract](../../integration.md) defines the implemented boundary.

## Representative behavior and acceptance

**App-led research.** Open Research Web, expand chat and ask for hands with more
than 12 DoF below USD 3,000. Desktop chat stays beside the app; the narrow
layout collapses it. Show the meaningful steps the user chose, not every
background read; present relevant products and highlight the displayed price
and DoF on the chosen model. Keep qualifications and unknowns visible; a capped
text search does not prove an exhaustive count. The compact panel reports real
progress and completion; expanding it recovers the conversation. This Phase 01
slice (R01, R07–R08, R20) uses native navigation, app-owned field targets and
published catalog evidence, with no generic query language, currency service
or cursor playback, and keeps existing bot/memory behavior; its evidence is in the [phase record](phases/phase-01/README.md).
Physical phone checks are deferred. After Research Web source changes, verify
its page separately from model answer quality.

**Research question.** Ask for risks in the latest research for a selected
company. The agent finds the right saved version, answers with references,
opens that report and focuses the relevant section. Record whether the view
command succeeded; a requested navigation alone is not success.

**Current-view question.** Select content or a saved result and ask "explain
this." Capture the originating device/tab context with the request. If the
user changes views meanwhile, handle stale view commands explicitly instead of
acting on an unrelated selection.

**Across apps.** Answer from research and a saved backtest, fetching evidence
through both integrations and opening both views side by side on desktop.
Keep source identities in the answer and any generated comparison. The future
phone layout gives equivalent access.

**Memory.** Remember a useful preference or project decision. Inspect the saved
item, its scope, source conversation and updates. Edit it, then see the
corrected value in a new conversation. A forgotten item is never silently
re-created from the same old conversation. Changing app facts are refreshed
from the app, not kept as permanent truth.

**History and context.** Search and reopen old conversations; inspect messages,
supplied app context, tool requests and results, references and outputs.
Compaction can summarize working history while keeping the recorded original.
Log available model usage and timing without secrets. Retention, redaction
and deletion mechanics are proposed design details.

**Generated output.** Build a chart or comparison from retrieved data, save it
with its inputs and source references, and reopen it. Run generated code in a
restricted execution environment; render generated interactive HTML in a
restricted browser preview with no inherited app credentials.

**Disconnect/restart.** Close the browser while a task runs; the host continues,
and reconnecting shows the task's actual status and results. Conversations,
memories and artifacts persist across service/container recreation. After a
host crash, show completed or interrupted status accurately; arbitrary commands
may not be safe to replay, and automatic resumption needs evidence.

**Unavailable app.** A disconnected or incompatible app does not break the
conversation or other apps; unavailable data and operations are reported
explicitly.

## Isolation and persistence

Use a small Docker Compose deployment in WSL. Inspect existing Docker tooling
before choosing Docker Engine in Ubuntu or Docker Desktop's WSL integration;
use one installation, not necessarily a new engine.

The workspace service holds provider credentials and persistent user records.
Agent-generated commands run separately with selected inputs and a dedicated
output area, never with broad home/Windows mounts, provider credentials or an
unrestricted Docker control socket. A trusted mechanism controls executor
startup and mounts; the agent cannot select host mounts or bypass restrictions
with its own runtime flags.

Use non-root execution, resource limits, explicit filesystem access and
restricted network paths for enabled tools. Enforce app API permissions outside
model instructions: filesystem isolation does not stop a writable API from
altering real data.

Keep the Tailscale access path; verify where its listener is before configuring
forwarding. Publish only the workspace entry point; app resources and
browser-side views must reach each client device. Verify phone connectivity
when its trial is requested.

Containers reduce impact but share a kernel; they are no absolute isolation
guarantee. Keep server command isolation distinct from browser preview
isolation.

Store conversations, memories, app registrations and outputs in explicit
persistent storage outside disposable container layers, with documented
backup, export and recovery. User records are never engineering scratch.

References: [Docker WSL](https://docs.docker.com/desktop/features/wsl/),
[Docker security](https://docs.docker.com/engine/security/),
[Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve).

## Selected foundation

Flutter owns new client features (R01). Node 24 and SQLite own the service
and records.
OpenCode 2.3.0 supplies the model/tool loop and compaction without a fork; the
[runtime decision](phases/phase-01/decisions/0001-agent-runtime.md) records the
comparison with DeepSeek Harness. Reopen it only for a demonstrated
requirement or maintenance problem.

Existing apps keep their own stacks and expose the app-owned HTTP/view bridge
of the [integration contract](../../integration.md). Shared client rules live
in the service; the [client platform decision](phases/phase-01/decisions/0002-client-platform.md)
records platform evidence and limits, and the
[Flutter plan](../flutter/master-plan.md) owns client status.

## Phases and requirement coverage

### Phase 01 — Harness selection and one useful app interaction

Prerequisites: this plan; read-only reference inspection; private fixtures for
initial tests.

Deliver the selected foundation, basic client workspace, DeepSeek configuration,
persistent chat/tool records, device-scoped page context, and an Analysis Web
read/navigation integration. Establish container boundaries before enabling
executable agent tools.

Exit evidence: on the MacBook, ask about a known report, get a sourced answer
and open its correct section. Verify chat and opening apps in a Windows browser.
Show chat surviving browser closure and persistent records surviving container
recreation, and working Tailscale access when live setup is available. Record
model and harness versions, real-provider status and any fixture-only evidence.

Covers R01, R05–R08, R12, R15; establishes the R16 boundary.

### Phase 02 — Generic multi-app workspace

Prerequisite: Phase 01's chosen integration contract and complete interaction.

Integrate Backtest Web and Humanoid Research Web for saved information and
view control; add registration/availability, tabs/split views, cross-app
questions and app instructions/skills.

Exit evidence: all three apps remain independently usable; one conversation
uses evidence from two apps and shows both views; a fourth unrelated fixture
app joins through registration/integration only; one unavailable app leaves
others working; simultaneous MacBook and Windows sessions navigate separately.

Covers R02–R04, R07–R08, R11 and the current R01 desktop layout.

### Phase 03 — Memory and inspection

Prerequisites: persisted conversations and project identity.

The first slice, before further app expansion: editable bot profiles and app
permissions, shared/bot memory, scoped history retrieval, explicit forwarding
and task checkpoints, on the existing SQLite store and OpenCode compaction.
Forwarding grants only messages present when forwarded. Relay enforces scopes;
the model selects useful notes. Project grouping remains a later part of this
phase; bots do not replace projects. A vector service, semantic retrieval,
background consolidation and automatic crash continuation need demonstrated
demand. Patterns came from [Anthropic](https://www.anthropic.com/research/components-of-agent-memory),
[Claude Code](https://code.claude.com/docs/en/memory),
[Letta](https://docs.letta.com/concepts/conversations) and
[LangGraph](https://docs.langchain.com/oss/python/concepts/memory) memory
designs, none of them a dependency.

Exit evidence: demonstrate remembering, cross-conversation retrieval, correcting,
and forgetting; test project boundaries and shared preferences; reopen full
history after context compaction; restore records from documented backup/export.

Covers R06, R09–R10 and R19.

### Phase 04 — Generated outputs and general tools

Prerequisites: app access, persistent outputs, and verified isolation boundaries.

Provide project-configured file/web/terminal tools and saved generated tables,
charts, documents and restricted interactive previews, with task status,
cancellation and reconnect for these operations.

Exit evidence: generate and reopen an evidence-linked comparison; verify that
commands cannot read unshared files or service secrets, or control the
container runtime; test configured network limits and browser preview
isolation; close the interface during execution, then reconnect to the real
result/status.

Covers R13–R14, completes R12 and R16.

Android and Windows packages, helper agents, new backtest execution, live app-data editing, scheduling, public sharing,
and a third-party marketplace are outside the first prototype commitment.

## Other repositories

The connected apps live in their own repositories, located in the local
machine notes named in AGENTS.md. A source repository is not proof of live
readiness: consult the [phase evidence](phases/phase-01/README.md) before
claiming an integration is verified, and follow each repository's
source/runtime rules when changing it.

## Implementation readiness and handoff

Provider credentials stay in private service storage outside source control,
set through an external key file or the UI. Never ask the user to paste a key
into chat, and never print it. Confirm permitted spend before a live benchmark;
none was set. Missing live credentials do not block source work and fixture
tests but stay an explicit verification gap.

The configured DeepSeek token is authorized for testing. Live requests need
the host's NordVPN connection unless that check is off. A DeepSeek reply and
Claude and DeepSeek model discovery passed; Claude replies remain unverified,
and the user reports OpenAI works ([provider record](phases/phase-01/working/provider-connections.md)).
Docker recreation and second-device Tailscale checks for Relay and Research
Web remain open prototype exits.

After all required exits pass, consolidate operational/contract docs and close
out the records. The prototype is not complete on source alone while required
Mac/browser, live-provider or integration checks are missing.

## Next

Verify vision-model PNG feedback on Mac. Defer read/write effects to the first
write, access scopes and versioned migrations to projects, and network policy
injection to the Docker executor. Revisit acknowledgements if bridge ownership
changes, and run lifecycles as needed.

The [Flutter handoff](../flutter/master-plan.md#next) records the user's Mac
checks of Stable 0.0.21 (2026-11-26) and the checks still open. The backend,
last deployed at `0ad0481` on 2026-12-02, connects the Browser on the Relay
port, not 3251: builds older than 0.0.17, and a Windows app built before
`acad2d8`, cannot read pages or transcripts. Windows checks wait until the
user returns to Windows.

The [coding sessions plan](../coding-sessions/master-plan.md) hands requests
to Claude Code or Codex sessions through a coding app in its own project; its
Next holds the steps.

Windows VPN tabs (R21) await the user's trial. Android VPN tabs (phase A) are
merged; of the phone run the user said "phone vpn is working" (2026-12-02),
the single checks unrecorded: [Browser VPN plan](../browser-vpn/master-plan.md#next).

Tab search (R23) matches meaning on a local GPU model. On the user's "wait
until local tab search working, deploy all tgt" (2026-12-02) the backend was
deployed at `2712456` and the Mac test build `tab-search` rebuilt from it; the engine reported ready.
Through the tailnet from Windows, a synthetic English page matched three
related queries and not an unrelated one, nor the one word "りんご". Unchecked
on the Mac: a Japanese input method query, a cross-language find, a typo, and
the dialog and full-screen guards of Ctrl+Shift+F, of which the user said
"tab-search working".

Tab limits (most loaded tabs, and on the Mac most page memory) are
widget-tested only; the Mac check is [Flutter handoff](../flutter/master-plan.md#next) item 11.

Bug recordings name each key pressed; the user has not yet confirmed leaving
out keys typed in password fields.

Spotify did not load on the Mac, nor YouTube video (report of 2026-12-02
12:09Z): the ad blocker's ping rule refused every third-party fetch, and the
first fix never reached the Mac, whose lists stay until the rules' version
changes. `8145c99`, deployed at `0ad0481`, changes it, but the app checked
only daily; it now checks hourly (needs a new Mac build). Unchecked: Spotify
and YouTube after the app restarts.

1. Verify a sourced two-app question on the user's saved records from the Mac.
   Both stock adapters run as local services registered with the live backend
   (since 2026-11-19), and the user opened both apps on the Mac
   ([Phase 02 evidence](phases/phase-02/README.md)).
2. With the configured real provider, evaluate sourced Research Web answers,
   memory correction and forgetting, and retrieval of old details after
   compaction.
3. Establish the Compose executor boundary before enabling any file-writing,
   terminal or code tool.
4. Serve the web page from the app backend so both clients share one set of
   records.
5. Android: see the [test build's Next](../flutter/android.md#next).
6. Have Analysis Web and Backtest Web serve the Relay protocol from their own
   projects, then retire the adapter project.
