import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import type { MemoryVersion, Run, Snapshot } from "../../shared/types.ts";
import { MemoryError } from "./error.ts";
import { History } from "./history.ts";
import type { MemoryHost } from "./host.ts";
import { addMemories, agentMemories } from "./memories.ts";
import { localDay, type MemoryScope, MemoryStore } from "./memory-store.ts";
import { ProjectStore } from "./project-store.ts";
import { addProjects, agentProjects } from "./projects.ts";
import { type MemoryState, memoryStates } from "./state.ts";
import { type MemoryToolName, memoryTools } from "./tools.ts";
import { openTables } from "./upgrade.ts";

// How Relay remembers: what the user said and decided, their projects, and what
// each answer was given of both. The rest of Relay imports only this file.
export { MemoryError };
export type { Gap } from "./history.ts";
export type { Chat, MemoryHost, Placed } from "./host.ts";
export type { MemoryScope, MemoryState };
/** The agent's memory and project tools: text, input, and what the record of a call keeps. */
export { type MemoryToolName, memoryTools };

/** One model step of a run. */
export interface At {
  runId: string;
  /** The model that is asked. */
  model: string;
}

/** What one step gives the model, in the two places it has in the workspace text. */
export type MemoryContext = {
  projects: ReturnType<ReturnType<typeof agentProjects>["given"]>;
  memories: {
    today: string;
    memories: ReturnType<ReturnType<typeof agentMemories>["given"]>["memories"];
    /** How many did not fit. */
    memoriesLeftOut: number;
    forgottenKeys: string[];
  };
};

/** Steps in a row that gave the model the same, as one. */
export interface MemoryRead {
  model: string;
  /** The time of each step; null for a run from before that was recorded. */
  at: string[] | null;
  steps: number;
  characters: number;
  leftOut: number;
  /** In the order given. A value undone or forgotten since has only its id. */
  memories: Array<(MemoryVersion & { key: string }) | { versionId: string; removed: true }>;
  /** The page as the step was given it, not as it is now. A version that Relay has no copy of has only its number. */
  page: { project: string; version: number; text?: string; removed?: true } | null;
}

/** What memory recorded of a run, in order. No reads: it was not recorded. */
export interface RunRecord {
  reads: MemoryRead[];
}

export interface Memory {
  /** The project a new question starts in. Changes nothing. */
  begin(chatId: string): Pick<Run, "projectId" | "projectBy">;
  /** What this step gives the model. Records the read. */
  context(at: At): MemoryContext;
  /** Runs one of `memoryTools`. When it throws, the message is a reason the agent can act on, and nothing has changed. */
  call(at: At, tool: MemoryToolName, input: unknown): unknown;
  /** Checks an answered question once for something to keep. Never throws; records how it ended. `again`: after a correction. */
  afterReply(runId: string, complete: (prompt: string, signal: AbortSignal) => Promise<string>, signal: AbortSignal, again?: boolean): Promise<void>;
  record(runId: string): RunRecord;
  /** The number of the last change to what memory holds. Each change is whole: a tool call, or a correction with all it moves, is one. */
  position(): number;
  /** What these readers could see after change `n`, and what is no longer known of it. */
  stateAt(n: number, readers: MemoryScope[]): MemoryState;
  /** Fills an empty memory with a state, as one change. "conflict" when it is not empty. */
  load(state: MemoryState): void;
  /** Puts a chat in a project or, with null, leaves each question in its own. "missing" for an unknown project. */
  placeChat(chatId: string, projectId: string | null): void;
  /**
   * Wrong project: moves an answered question with what it saved. Gives the
   * runs to check again. "missing" for an unknown project, or "conflict" when
   * the user chose the chat's project.
   */
  correct(runId: string, projectId: string | null): string[];
  /** What a chat shows of its saves and page suggestions. */
  shownIn(chatId: string): Pick<Snapshot, "memoryIds" | "memoryVersions" | "undoneVersions" | "openSuggestions">;
  /** Undefined for no such project. */
  projectName(id: string): string | undefined;
  /**
   * Keeps the memories a chat left, without their link to it, and erases the
   * values from it that are kept only privately, but those of `kept`. Call it
   * inside the transaction that deletes the chat, and `clearDeleted` after it.
   */
  chatDeleted(chatId: string, kept?: string[]): void;
  /** Clears the file of what `chatDeleted` erased, if anything. It can hold up Relay for a moment, so call it once, after the last of several chats. */
  clearDeleted(): void;
  /** The user's own side: `/api/memories` and `/api/projects`. A refusal is thrown. */
  routes(): Hono;
}

/**
 * Opens memory in the host's database, whose connection it shares, and makes
 * or upgrades its tables. The host's own tables must be there (see
 * `MemoryHost`), but `Store` calls this in the middle of its constructor,
 * before its later columns and its SQL function `project_name` exist. So
 * while it opens, memory may call only `rewriteTools`, `transaction` and `clock`
 * of the host.
 */
export function openMemory(db: DatabaseSync, host: MemoryHost): Memory {
  openTables(db, host);
  const history = new History(db, host), projects = new ProjectStore(db, host, history), memories = new MemoryStore(db, host, projects, history);
  const states = memoryStates(db, history, projects);
  memories.clearGone();
  const agent = agentMemories(host, projects, memories, history), placing = agentProjects(host, projects, memories);
  const tools: Record<MemoryToolName, (run: Run, input: Record<string, unknown>, model: string) => unknown> = {
    memory_search: (run, input) => agent.search(run, typeof input.query === "string" ? input.query : ""),
    memory_save: agent.saveSaid,
    memory_forget: agent.forget,
    project_use: placing.use,
    project_read(run, input, model) {
      const { id, name, page } = placing.other(run, input);
      const given = agent.ofProject(id);
      memories.recordGiven(run.id, model, given, id, page.version);
      return { project: name, page: page.text, memories: given.memories, memoriesLeftOut: given.leftOut };
    },
    project_page_suggest: placing.suggestPage,
  };
  return {
    begin: (chatId) => projects.startOf(chatId),
    context({ runId, model }) {
      const run = host.run(runId)!, given = agent.given(run), project = placing.given(run);
      memories.recordGiven(runId, model, given, run.projectId, project.project?.page.version);
      return {
        projects: project,
        memories: { today: localDay(host.clock.now()), memories: given.memories, memoriesLeftOut: given.leftOut, forgottenKeys: agent.forgottenKeys(run) },
      };
    },
    call({ runId, model }, tool, input) {
      const run = host.run(runId)!;
      return history.change(() => tools[tool](run, input as Record<string, unknown>, model), { runId, chatId: run.conversationId });
    },
    afterReply: agent.afterReply,
    record(runId) {
      const run = host.run(runId);
      // An older step has no project of its own: it was in the run's, as it was before any correction.
      const first = run?.projectFirst ? run.projectFirst.id : run?.projectId;
      return { reads: memories.given(runId).map(({ projectId, pageVersion, ...step }) =>
        ({ ...step, page: projects.pageGiven(projectId ?? first, pageVersion) })) };
    },
    position: () => history.position(),
    stateAt: states.at,
    load: states.load,
    placeChat(chatId, projectId) {
      if (projectId !== null && projects.nameOf(projectId) === undefined) throw new MemoryError("missing", "Project not found.");
      const from = host.chat(chatId)!.projectId;
      if (from !== projectId) history.change(() => {
        host.setChatProject(chatId, projectId);
        history.note("chats", { from, to: projectId });
      }, { chatId });
    },
    correct: (runId, projectId) => history.change(() => placing.correct(runId, projectId), { chatId: host.run(runId)!.conversationId }),
    shownIn: (chatId) => ({ ...memories.savesFrom(chatId), openSuggestions: projects.openSuggestions(chatId) }),
    projectName: (id) => projects.nameOf(id),
    chatDeleted: (chatId, kept = []) => memories.chatDeleted(chatId, kept),
    clearDeleted: () => history.clearDeleted(),
    routes() {
      const app = new Hono();
      addMemories(app, host, projects, memories);
      addProjects(app, projects);
      return app;
    },
  };
}
