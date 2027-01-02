import type { ProviderMode, ReasoningEffort } from "./provider.ts";
export type { ProviderMode, ReasoningEffort } from "./provider.ts";

export interface Source {
  appId: string;
  resourceId: string;
  revision: string;
  title: string;
  sourceUrl: string;
}

export interface Resource {
  appId: string;
  resourceId: string;
  title: string;
  sourceUrl: string;
}

export interface Report {
  source: Source;
  sections: Array<{ id: string; title: string; text: string }>;
}

export interface ViewState {
  query?: string;
  filters?: Record<string, string>;
  language?: string;
}

export interface AppView {
  reportHandler?: boolean;
  url: string;
  origin: string;
  sandbox?: string; // Omitted only for an operator-trusted native app.
  native: true;
}

export interface Operation {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>; // JSON Schema; the app owns argument semantics.
}

export interface OperationImage {
  mimeType: "image/png";
  base64: string;
}

/** A place in an app that an answer can link to. It opens as the app is when the link is pressed; Relay keeps no copy of it. */
export interface AppLink {
  /** Written by Relay. */
  appId: string;
  /** Names the item within its app, the same in every result: 1 to 200 of A-Z a-z 0-9 : . _ ~ -. The model reads it and `view`: no path, address or secret. */
  id: string;
  view: Pick<ViewIntent, "viewId" | "state" | "targetIds">;
  /** Written by Relay: `#<appId>/<id>`, the app's id URI-encoded. It names no host. */
  href: string;
}

export interface OperationResult {
  data: unknown;
  sources?: Source[];
  links?: AppLink[];
  image?: OperationImage;
}

export interface OperationProgress {
  type: "progress";
  message: string;
}

export interface ViewIntent {
  viewId: string;
  explanation?: string; // Short plain-text remark attached to the first target or view.
  state?: Record<string, unknown>; // App-owned JSON state.
  targetIds?: string[];
  source?: Source;
}

export interface SurfaceContext extends ViewIntent {
  selection?: string;
  generation: number;
}

export interface AppContext {
  appId: string;
  viewToken?: string;
  viewState?: ViewState;
  surface?: SurfaceContext;
}

export interface ViewContext {
  source: Source;
  viewToken: string;
  sectionId?: string;
  highlightIds?: string[];
  selection?: string;
  viewState?: ViewState;
}

export interface Conversation {
  id: string;
  title: string;
  botId: string | null;
  /** The project the user chose for all of it; null when Relay chooses one for each message. */
  projectId: string | null;
  projectName: string | null;
  reasoningEffort?: ReasoningEffort | null;
  createdAt: string;
  /** Kept from auto-clean and listed first. Only the conversation list gives it. */
  pinned?: boolean;
}

/** What the user groups conversations, the decisions made in them and one page under. It spans bots and apps. */
export interface Project {
  id: string;
  name: string;
  createdAt: string;
  /** The user's own summary: goal, decisions, open problems, links. Version 0 is not written yet. */
  page: { version: number; text: string };
  /**
   * A whole page suggested in place of this one, until the user decides or the
   * page changes: by the agent in a conversation or, with none, by Relay, to
   * take out the lines that still say what the user forgot. Those are
   * `takesOut`, which the agent's own suggestion in its place keeps.
   */
  suggestion: { id: string; text: string; conversationId: string | null; createdAt: string; takesOut?: string[] } | null;
}

export interface BotInput {
  name: string;
  objective: string;
  scope: string;
  appIds: string[];
}

export interface TrashedConversation extends Conversation {
  trashedAt: string;
}

export interface Bot extends BotInput {
  id: string;
  createdAt: string;
  updatedAt: string;
}

/** One value a memory has or had: what the user said, or typed in the Memory dialog. */
export interface MemoryValue {
  content: string;
  /** Inferred: the agent's reading of what the user said. It never replaces what the user stated or edited. */
  origin: "stated" | "inferred" | "hand edit" | "approved";
  /** Approval is a new user decision. The quote and source belong to the earlier message. */
  approval?: { proposalId: string; baseVersionId: string; sourceAt: string; edited: boolean };
  /** The user's exact words; none for a hand edit, or for a value saved before Relay kept them. */
  words?: string;
  /** When the user said or typed it. The newest statement wins, whenever it is saved. */
  statedAt: string;
  /** When it takes effect, if not at once: a date (YYYY-MM-DD), or the user's words, such as "the next prototype". */
  appliesFrom?: string;
  /** The user reopened the decision: nothing is decided until they decide again. */
  open?: boolean;
  /** It also ends the values planned before it. */
  endsPlans?: boolean;
  sourceConversationId?: string;
  sourceMessageId?: string;
}

/** An inferred rewrite awaiting a decision, never a saved version. */
export interface MemoryProposal {
  proposalId: string;
  sourceMessageId?: string;
  targetId: string;
  baseVersionId: string;
}

/** The decision stays with a proposal even when a correction moves the resulting version. */
export interface MemoryDecision extends MemoryProposal {
  decision: "approved" | "dismissed";
  decidedAt: string;
}

/** The changes a person can review under the reply that proposed them. */
export interface MemoryRewrite extends MemoryProposal {
  runId: string;
  key: string;
  owner: string;
  appliesTo: string;
  before: string;
  proposed: MemoryValue;
}

export interface MemoryVersion extends MemoryValue {
  versionId: string;
  savedAt: string;
}

/** A value with the memory it belongs to. Its owner, key and appliesTo together name one memory. */
export interface SavedMemory extends MemoryVersion {
  id: string;
  /** The bot or the project it belongs to, never both; neither for a shared one. */
  botId: string | null;
  projectId: string | null;
  key: string;
  /** The one case it holds for, such as "bench prototype"; empty for everywhere. */
  appliesTo: string;
}

/** A memory as it stands: its value now, or its newest planned value when it has none yet. */
export interface Memory extends SavedMemory {
  createdAt: string;
  /** Other values that take effect later. */
  planned: MemoryVersion[];
  /** Values since replaced, newest first. */
  earlier: MemoryVersion[];
}

export interface Forward {
  id: string;
  sourceConversationId: string;
  targetConversationId: string;
  sourceTitle: string;
  note: string;
  createdAt: string;
  messageIds: string[];
}

export interface Checkpoint {
  content: string;
  updatedAt: string;
}

export interface HistoryMatch {
  conversationId: string;
  /** Left out when the reader may not read the conversation's first message, which it repeats. */
  conversationTitle?: string;
  message: Message;
  snippet: string;
}

export interface HistoryPage {
  /** Its title is left out as in HistoryMatch. */
  conversation: Omit<Conversation, "title"> & { title?: string };
  messages: Message[];
  total: number;
  nextOffset?: number;
}

export interface Message {
  hasCapture?: boolean;
  id: string;
  role: "user" | "assistant";
  text: string;
  createdAt: string;
  context?: ViewContext;
  appContext?: AppContext;
}

export interface Run {
  id: string;
  conversationId: string;
  /** The question it answers; missing for a run from before 2026-12-26. */
  messageId?: string;
  /** The project its question is about, null for none. It stays when the conversation moves to another. */
  projectId?: string | null;
  /** Its name now; only in a snapshot. */
  projectName?: string | null;
  /**
   * Who settled it: the user, for the conversation or for this question; or the
   * agent, by choosing it or by saving there. "carried" is nobody
   * yet: it is the last question's, or that of an earlier one it corrects.
   * Absent when there was no project to pick.
   */
  projectBy?: "user" | "agent" | "carried";
  /** What it was before the user corrected it. */
  projectFirst?: { id: string | null; by?: Run["projectBy"]; at: string };
  status: "running" | "completed" | "cancelled" | "interrupted" | "failed";
  startedAt: string;
  finishedAt?: string;
  error?: string;
  usage?: Record<string, number>;
  responseStyle?: "quick" | "standard" | "detailed";
  admittedAt?: string;
  firstTextAt?: string;
  /** The release of Relay it ran on, and the thinking effort it got. Missing when Relay did not record them. */
  releaseId?: string;
  effort?: ReasoningEffort;
  /** Each check of its question for something to remember: one after a completed reply, and another when the user puts it in another project and nothing it saved moves there. */
  memoryChecks?: MemoryCheck[];
}

/** One check after a reply: when it ran and how it ended. It holds no value, so forgetting need not reach it. */
export interface MemoryCheck {
  startedAt: string;
  endedAt: string;
  /**
   * "saved": at least one value. "proposed": only suggestions, no save. "nothing": the model proposed none, or only
   * what stands already. "refused": it proposed some and none was saved.
   * "failed": no answer that can be read, or Relay stopped. "skipped": the
   * agent had already called memory_save, not just misquoted, or memory_forget.
   */
  outcome: "saved" | "proposed" | "nothing" | "refused" | "failed" | "timed out" | "skipped";
  /** Relay's own reason for each save it refused. */
  refused?: string[];
}

export interface ToolRecord {
  id: string;
  runId: string;
  name: string;
  input: unknown;
  output: unknown;
  progress?: OperationProgress[];
  status?: "running" | "completed";
  createdAt: string;
  /** The model step of its run that called it, from 1. Missing when it was not recorded, and for what Relay itself saved after a reply. */
  step?: number;
  /** The number of the last change to memory when it began. */
  seq?: number;
  /** A file the result left in the conversation, served at the tool's file route. */
  file?: { name: string; mimeType: string };
}

interface CommandBase {
  id: string;
  runId: string;
  deviceId: string;
  tabId: string;
  expectedViewToken: string | null;
  status: "pending" | "applied" | "stale" | "failed";
  error?: string;
}

export interface NavigateCommand extends CommandBase {
  kind: "navigate";
  source: Source;
  sectionId: string;
  highlightIds?: string[];
  viewState?: ViewState;
}

export interface PresentCommand extends CommandBase {
  kind: "present";
  appId: string;
  intent: ViewIntent;
  expectedGeneration: number;
  context?: SurfaceContext;
}

export type ViewCommand = NavigateCommand | PresentCommand;

/** A mark that an answer was wrong, for review. It changes no memory and no search. */
export interface WrongAnswer {
  messageId: string;
  by: "user" | "agent";
  note: string;
  at: string;
}

export interface Snapshot {
  conversation: Conversation;
  messages: Message[];
  runs: Run[];
  tools: ToolRecord[];
  commands: ViewCommand[];
  forwards: Forward[];
  checkpoint?: Checkpoint;
  /** Ids of every memory there is, so that a save whose memory is missing here was forgotten. */
  memoryIds: string[];
  /** The values saved from this conversation that remain, whoever owns them, and whether each stands or was replaced. One missing here was undone or forgotten. */
  memoryVersions: Record<string, "stands" | "replaced">;
  /** The values saved from this conversation that were undone, and that Relay keeps privately until the user forgets them for good or deletes the conversation. */
  undoneVersions: string[];
  wrongAnswers: WrongAnswer[];
  /** Ids of the project pages suggested in this conversation that still wait for the user. */
  openSuggestions: string[];
  memoryRewrites: MemoryRewrite[];
}

export interface WorkspaceConfig {
  provider: {
    mode: ProviderMode;
    model: string;
    supportsReasoningEffort?: boolean;
    effortChoices?: readonly ReasoningEffort[];
  };
  apps: Array<{ id: string; name: string; description: string; resourceId?: string; protocolVersion?: 2; capabilities?: Record<string, boolean>; hasView?: boolean }>;
}

export interface ProviderModel { id: string; name: string; supportsReasoningEffort?: boolean; effortChoices?: readonly ReasoningEffort[]; }
export interface ProviderModelRequest { mode: ProviderMode; }

// hasKey means a key is configured. Only a provider request checks validity.
// keyStatus describes the active connection for live modes.
export interface ProviderSettings {
  mode: ProviderMode;
  model: string;
  reasoningEffort?: ReasoningEffort;
  hasKey: boolean;
  keyStatus?: string;
}

export interface ProviderUpdate {
  mode: ProviderMode;
  model: string;
  reasoningEffort?: ReasoningEffort;
}
