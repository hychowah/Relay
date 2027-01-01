import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import type { Run, Snapshot } from "../../shared/types.ts";
import { describe, type ManagerDescription } from "./describe.ts";
import { MemoryError } from "./error.ts";
import { History, type MemorySave, type RecordedValue, type StoredValue } from "./history.ts";
import type { MemoryHost } from "./host.ts";
import { addMemories, agentMemories } from "./memories.ts";
import { MemoryStore } from "./memory-store.ts";
import { ProjectStore } from "./project-store.ts";
import { addProjects, agentProjects } from "./projects.ts";
import { type Reader, type ReadPath, Reads } from "./reads.ts";
import { type GivenMemory, type GivenProjects, localDay, type MemoryScope } from "./stages/contracts.ts";
import { type MemoryState, memoryStates } from "./state.ts";
import { memoryGuidance, type MemoryTool, type MemoryToolName, memoryTools } from "./tools.ts";
import { openTables } from "./upgrade.ts";

// How Relay remembers: what the user said and decided, their projects, and what
// each answer was given of both. The rest of Relay imports only this file.
export { MemoryError };
export type { Gap, MemorySave, StoredValue } from "./history.ts";
export type { Chat, Corrected, MemoryHost, Placed } from "./host.ts";
export type { ManagerDescription, MemoryScope, MemoryState };
/** The agent's memory and project tools: text, input, and what the record of a call keeps. */
export { type MemoryToolName, memoryTools };

/** One model step of a run, and its tool call when it makes one. The step is null when it is not known. */
export interface At extends Reader {
  runId: string;
}

/**
 * What one step gives the model, in the three places it has in the workspace
 * text. `projects` and `memories` are fields of the state there, whose names
 * and shape are the memory's own: its guidance explains them.
 */
export interface MemoryContext {
  /** How to read and use the rest: one passage of the text before the state. */
  guidance: string;
  projects: object;
  memories: object;
}

/** One time that a model was given something of memory. */
export interface MemoryRead {
  /** Null when it was not recorded, and for the check after a reply, which is no step. */
  step: number | null;
  /** Null: from before 2026-12-27, when nothing told a step's own reading from that of `project_read`. */
  path: ReadPath | null;
  /** The record of the tool call that read, with its query. */
  toolId: string | null;
  /** The state it read, for `stateAt`. */
  position: number | null;
  at: string | null;
  releaseId: string | null;
  /** The project whose values it was given beside the bot's and the shared ones, null for none. */
  projectId: string | null;
  /** Only for one from before releases were recorded, which name it since. */
  model: string | null;
  /** The ids of all that was found, in order; null when only the number of those left out is known. */
  returned: string[] | null;
  /** What it was given, in order. A value no longer in memory has only its id. */
  memories: RecordedValue[];
  /** The memories that did not fit, each by the id of the value that stands, or only how many. */
  leftOut: string[] | number;
  characters: number;
  /** The page as the step was given it, not as it is now. A version that Relay has no copy of has only its number. */
  page: { project: string; version: number; text?: string; removed?: true } | null;
}

/** What memory recorded of a run, in order. */
export interface RunRecord {
  reads: MemoryRead[];
  saves: MemorySave[];
  /** What nobody can tell: whether it was given anything, at which steps, or whether `saves` is all it saved. */
  missing: Array<"reads" | "steps" | "saves">;
}

/**
 * All that a memory must provide to be tried in a replay, as the exports of the
 * `index.ts` that stands in this one's place. Its tools, tables and stages are
 * its own. A replay of what an answer looked up calls `memory_search` and
 * `project_read`: one without these is judged on what its context gives.
 */
export interface ManagerModule {
  /** The agent's tools, by name. */
  memoryTools: Record<string, MemoryTool>;
  /** Opens it in a database that may be empty, whose connection it shares with the host. */
  openMemory(db: DatabaseSync, host: MemoryHost): MemoryManager;
}

/**
 * What an opened memory on trial does: all that an answer needs, the record of
 * it, and a state to begin with. How it remembers is its own. It uses only the
 * database and the host it is given: every time comes from the host's clock,
 * and it reaches a model only by `complete` and by what its tools and its
 * context say.
 */
export interface MemoryManager {
  /** How this memory works: its contract, stages, limits and prompts. No secret, and nothing of the user's. */
  describe(): ManagerDescription;
  /** The project a new question starts in. Changes nothing. */
  begin(chatId: string): Pick<Run, "projectId" | "projectBy">;
  /** What this step gives the model, with the guidance to read it. Records the read. */
  context(at: At): MemoryContext;
  /** Runs one of its `memoryTools`. When it throws, the message is a reason the agent can act on, and nothing has changed. */
  call(at: At, tool: string, input: unknown): unknown;
  /** Checks an answered question once for something to keep. Never throws; records how it ended. `again`: after a correction. */
  afterReply(runId: string, complete: (prompt: string, signal: AbortSignal) => Promise<string>, signal: AbortSignal, again?: boolean): Promise<void>;
  /** All it gave and saved in a run, with when each value became usable. Only what is said here counts as given or saved. */
  record(runId: string): RunRecord;
  /**
   * Fills an empty memory with a state, as one change. "conflict" when it is
   * not empty. Values, memories and projects keep their ids.
   */
  load(state: MemoryState): void;
  /** The number of the last change to what memory holds. Each change is whole: a tool call, or a correction with all it moves, is one. */
  position(): number;
  /** Undefined for no such project. Relay asks for it whenever it reads a chat that the user put in one. */
  projectName(id: string): string | undefined;
}

/**
 * What Relay needs besides, to live with it. Relay calls none of this to answer
 * a question, so a memory on trial does without: it is for the user's own side
 * (`routes`, `shownIn`, `placeChat`, `correct`), for deletions (`chatDeleted`,
 * `eraseUnneeded`), and for the past states and values that tests are made of.
 * One that goes live must also export `MemoryError`, and open the tables that
 * are there, whose `projects` older databases tie to Relay's chats by a foreign
 * key.
 */
export interface Memory extends MemoryManager {
  context(at: At): MemoryContext & {
    projects: GivenProjects;
    memories: {
      today: string;
      memories: GivenMemory[];
      /** How many did not fit. */
      memoriesLeftOut: number;
      forgottenKeys: string[];
    };
  };
  call(at: At, tool: MemoryToolName, input: unknown): unknown;
  /** Every project's page, as it stands and in the versions that Relay keeps. */
  pages(): Array<{ projectId: string; version: number; text: string }>;
  /** These values, or all, with their memories, also those that Undo or a correction took out, for tests only. One forgotten is left out. */
  values(versionIds?: string[]): StoredValue[];
  /** What these readers could see after change `n`, and what is no longer known of it. */
  stateAt(n: number, readers: MemoryScope[]): MemoryState;
  /** The changes after `from`, up to and with `to`. `runId`: who made it, null for the user and for a chat deleted since. `placed`: the questions that it put in another project. */
  changes(from: number, to: number): Array<{ position: number; runId: string | null; placed: string[] }>;
  /** Puts a chat in a project or, with null, leaves each question in its own. "missing" for an unknown project. */
  placeChat(chatId: string, projectId: string | null): void;
  /**
   * Wrong project: moves an answered question with what it saved. Gives the
   * runs to check again. "missing" for an unknown project, or "conflict" when
   * the user chose the chat's project.
   */
  correct(runId: string, projectId: string | null): string[];
  /** What a chat shows of its saves and page suggestions. */
  shownIn(chatId: string): Pick<Snapshot, "memoryIds" | "memoryVersions" | "undoneVersions" | "openSuggestions" | "memoryRewrites">;
  /**
   * Keeps the memories a chat left, without their link to it. Erases what was
   * recorded of its readings, and the values from it that are kept only
   * privately and that no test uses. Call it inside the transaction that deletes the chat.
   */
  chatDeleted(chatId: string): void;
  /** Erases the values kept only privately that have no chat and that no test uses. Call it when a test stops using values. */
  eraseUnneeded(): void;
  /** The user's own side: `/api/memories` and `/api/projects`. A refusal is thrown. */
  routes(): Hono;
}

/**
 * Opens memory in the host's database, whose connection it shares, and makes
 * or upgrades its tables. The host's own tables must be there (see
 * `MemoryHost`), but `Store` calls this in the middle of its constructor,
 * before its later columns and its SQL function `project_name` exist. So
 * while it opens, memory may call only `rewriteTools`, `transaction`, `clock` and
 * `erased` of the host.
 */
export function openMemory(db: DatabaseSync, host: MemoryHost): Memory {
  openTables(db, host);
  const history = new History(db, host), reads = new Reads(db, host, history), projects = new ProjectStore(db, host, history), memories = new MemoryStore(db, host, projects, history);
  const states = memoryStates(db, history, projects);
  memories.clearGone();
  const agent = agentMemories(host, projects, memories, history, reads), placing = agentProjects(host, projects, memories, history);
  const tools: Record<MemoryToolName, (run: Run, input: Record<string, unknown>, at: At) => unknown> = {
    memory_search: (run, input, at) => agent.search(run, typeof input.query === "string" ? input.query : "", at),
    memory_save: agent.saveSaid,
    memory_forget: agent.forget,
    project_use: placing.use,
    project_read(run, input, at) {
      const { id, name, page } = placing.other(run, input);
      const { memories, reading } = agent.ofProject(id);
      reads.add(run, "project_read", at, reading, id, page.version);
      return { project: name, page: page.text, memories, memoriesLeftOut: reading.leftOut.length };
    },
    project_page_suggest: placing.suggestPage,
  };
  return {
    describe,
    begin: (chatId) => projects.startOf(chatId),
    context(at) {
      const run = host.run(at.runId)!, { memories, reading } = agent.given(run), project = placing.given(run);
      reads.add(run, "context", at, reading, run.projectId, project.project?.page.version);
      return {
        guidance: memoryGuidance,
        projects: project,
        memories: { today: localDay(host.clock.now()), memories, memoriesLeftOut: reading.leftOut.length, forgottenKeys: agent.forgottenKeys(run) },
      };
    },
    call(at, tool, input) {
      const run = host.run(at.runId)!;
      return history.change(() => tools[tool](run, input as Record<string, unknown>, at), { runId: run.id, chatId: run.conversationId });
    },
    afterReply: agent.afterReply,
    record(runId) {
      const run = host.run(runId);
      // An older step has no project of its own: it was in the run's, as it was before any correction.
      const first = run?.projectFirst ? run.projectFirst.id : run?.projectId;
      const given = reads.of(runId).map(({ projectId, pageVersion, included, ...read }) =>
        ({ ...read, projectId: read.path === null ? projectId ?? first ?? null : projectId, memories: memories.valuesOf(included), page: projects.pageGiven(projectId ?? first, pageVersion) }));
      const saves = history.savedBy(runId).map(({ versionId, ...save }) => ({ value: memories.valuesOf([versionId])[0], ...save }));
      // An older release recorded no paths, and maybe not that a save was this run's. A check can run again long after it, and tells nothing of the steps.
      const ofSteps = given.filter(({ path }) => path !== "check"), recorded = ofSteps.some(({ path }) => path !== null);
      return { reads: given, saves, missing: [
        ...(recorded ? [] : ofSteps.length ? ["steps" as const] : ["reads" as const, "steps" as const]),
        ...(recorded && run && run.startedAt >= history.began() ? [] : ["saves" as const]),
      ] };
    },
    values: (versionIds) => history.valuesById(versionIds),
    pages: () => projects.pages(),
    position: () => history.position(),
    stateAt: states.at,
    changes: (from, to) => history.between(from, to),
    load: states.load,
    placeChat(chatId, projectId) {
      if (projectId !== null && projects.nameOf(projectId) === undefined) throw new MemoryError("missing", "Project not found.");
      const from = host.chat(chatId)!.projectId;
      if (from !== projectId) history.change(() => {
        host.setChatProject(chatId, projectId);
        history.note("chats", { from, to: projectId });
      }, { chatId });
    },
    correct: (runId, projectId) => history.change(() => placing.correct(runId, projectId, "user"), { chatId: host.run(runId)!.conversationId }),
    shownIn: (chatId) => ({ ...memories.savesFrom(chatId), memoryRewrites: memories.rewrites.pending(chatId), openSuggestions: projects.openSuggestions(chatId) }),
    projectName: (id) => projects.nameOf(id),
    eraseUnneeded: () => memories.eraseUnneeded(),
    chatDeleted(chatId) {
      memories.chatDeleted(chatId);
      reads.chatDeleted(chatId);
    },
    routes() {
      const app = new Hono();
      addMemories(app, host, projects, memories);
      memories.rewrites.routes(app);
      addProjects(app, projects);
      return app;
    },
  };
}
